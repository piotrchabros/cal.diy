import type { OrganizationRoleDto } from "@calcom/lib/dto/OrganizationDto";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import type { Mock } from "vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryOrganizationMembershipRepository } from "../tests/InMemoryOrganizationMembershipRepository";
import { InMemoryOrganizationRepository } from "../tests/InMemoryOrganizationRepository";
import {
  OrganizationMembershipService,
  USERNAME_TAKEN_IN_ORGANIZATION,
} from "./OrganizationMembershipService";

const { mockLogInfo } = vi.hoisted(() => ({ mockLogInfo: vi.fn() }));

vi.mock("@calcom/lib/logger", () => ({
  default: { getSubLogger: () => ({ info: mockLogInfo, debug: vi.fn(), warn: vi.fn() }) },
}));

const ORG_ID = 10;
const OTHER_ORG_ID = 20;
const DEFAULT_ORG_ID = 30;
const DEFAULT_DOMAIN = "cal.example.com";

const FORBIDDEN_CHANGE = "organization_only_managers_can_change_roles";
type Invitee = {
  id: number;
  email: string;
  name: string | null;
  locale: string | null;
  organizationId: number;
  username: string | null;
  hasPassword: boolean;
};

function buildUserRepository() {
  return {
    findInviteeByEmail: vi.fn<(p: { email: string }) => Promise<Invitee | null>>().mockResolvedValue(null),
    createInvitedWithPendingTeamMembership: vi.fn().mockResolvedValue({
      id: 77,
      email: "new@acme.com",
      locale: "pl",
    }),
  };
}

const FORBIDDEN_OWNER = "organization_only_owners_can_manage_owner_role";

async function expectRejection(promise: Promise<unknown>, code: ErrorCode, message: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ErrorWithCode);
  if (!(error instanceof ErrorWithCode)) return;
  expect(error.code).toBe(code);
  expect(error.message).toBe(message);
}

describe("OrganizationMembershipService", () => {
  let organizationRepository: InMemoryOrganizationRepository;
  let membershipRepository: InMemoryOrganizationMembershipRepository;
  let service: OrganizationMembershipService;
  let userRepository: ReturnType<typeof buildUserRepository>;
  let sendInvite: Mock;
  let disableByFrom: Mock;
  let updateToUrl: Mock;
  let getBaseUrl: Mock;
  let uploadAvatar: Mock;
  let moveUser: Mock;
  let addMemberToTeams: Mock;

  beforeEach(() => {
    userRepository = buildUserRepository();
    sendInvite = vi.fn().mockResolvedValue(undefined);
    disableByFrom = vi.fn().mockResolvedValue(0);
    updateToUrl = vi.fn().mockResolvedValue(0);
    getBaseUrl = vi.fn().mockResolvedValue("https://acme.com");
    uploadAvatar = vi.fn().mockResolvedValue("https://cal.example.com/api/avatar/new.png");
    moveUser = vi.fn().mockResolvedValue({ userId: 3, organizationId: DEFAULT_ORG_ID, username: "user3" });
    addMemberToTeams = vi.fn().mockResolvedValue({ added: 0 });
    organizationRepository = new InMemoryOrganizationRepository();
    membershipRepository = new InMemoryOrganizationMembershipRepository();
    organizationRepository.seed({ id: ORG_ID, name: "Acme", slug: "acme", domain: "acme.com" });
    organizationRepository.seed({ id: OTHER_ORG_ID, name: "Globex", slug: "globex", domain: "globex.com" });
    organizationRepository.seed({ id: DEFAULT_ORG_ID, name: "Cal", slug: "cal", domain: DEFAULT_DOMAIN });
    mockLogInfo.mockClear();
    service = new OrganizationMembershipService(
      {
        organizationMembershipRepository: membershipRepository,
        organizationRepository,
        organizationsConfig: { defaultDomain: DEFAULT_DOMAIN },
        userRepository,
        teamInviteService: { sendInvite },
        tempOrgRedirectRepository: { disableByFrom, updateToUrl },
        organizationMoveService: { moveUser },
        organizationUrlService: { getBaseUrl },
        assignAllTeamMembersHostService: { addMemberToTeams },
      },
      uploadAvatar
    );
  });

  describe("addMember", () => {
    it("creates the profile and accepted membership for a user of the organization", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: ORG_ID });

      const result = await service.addMember({ organizationId: ORG_ID, userId: 1, role: "ADMIN" });

      expect(result).toEqual({ userId: 1, organizationId: ORG_ID, role: "ADMIN" });
      expect(membershipRepository.users.find((user) => user.id === 1)?.organizationId).toBe(ORG_ID);
      expect(membershipRepository.profiles).toEqual([
        { userId: 1, organizationId: ORG_ID, username: "alice" },
      ]);
      expect(membershipRepository.memberships).toEqual([
        { userId: 1, teamId: ORG_ID, role: "ADMIN", accepted: true },
      ]);
      expect(disableByFrom).toHaveBeenCalledWith({ fromOrgId: ORG_ID, from: "alice", types: ["User"] });
      expect(addMemberToTeams).toHaveBeenCalledWith({ userId: 1, teamIds: [ORG_ID] });
    });

    it("keeps the new member when the host sync fails", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: ORG_ID });
      addMemberToTeams.mockRejectedValueOnce(new Error("db down"));

      const result = await service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER" });

      expect(result).toEqual({ userId: 1, organizationId: ORG_ID, role: "MEMBER" });
      expect(membershipRepository.memberships).toEqual([
        { userId: 1, teamId: ORG_ID, role: "MEMBER", accepted: true },
      ]);
    });

    it("rejects a user who belongs to another organization", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: OTHER_ORG_ID });

      await expectRejection(
        service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER" }),
        ErrorCode.Conflict,
        "user_belongs_to_another_organization"
      );
    });

    it("rejects a user without a username", async () => {
      membershipRepository.seedUser({ id: 1, username: null, organizationId: ORG_ID });

      await expectRejection(
        service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER" }),
        ErrorCode.PreconditionFailed,
        "organization_user_needs_username"
      );
    });

    it("rejects a username already taken in the organization", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: ORG_ID });
      membershipRepository.seedProfile({ userId: 2, organizationId: ORG_ID, username: "alice" });

      await expectRejection(
        service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER" }),
        ErrorCode.Conflict,
        "username_taken_in_organization"
      );
      expect(disableByFrom).not.toHaveBeenCalled();
      expect(addMemberToTeams).not.toHaveBeenCalled();
    });

    it("uses the given username for a user without one", async () => {
      membershipRepository.seedUser({ id: 1, username: null, organizationId: ORG_ID });
      const addMember = vi.spyOn(membershipRepository, "addMember");

      await service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER", username: "alice" });

      expect(addMember).toHaveBeenCalledWith({
        organizationId: ORG_ID,
        userId: 1,
        username: "alice",
        role: "MEMBER",
      });
      expect(disableByFrom).toHaveBeenCalledWith({ fromOrgId: ORG_ID, from: "alice", types: ["User"] });
    });

    it("checks the given username, not the stored one, for conflicts", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: ORG_ID });
      membershipRepository.seedProfile({ userId: 2, organizationId: ORG_ID, username: "taken" });
      const isUsernameTaken = vi.spyOn(membershipRepository, "isUsernameTaken");

      await expectRejection(
        service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER", username: "taken" }),
        ErrorCode.Conflict,
        USERNAME_TAKEN_IN_ORGANIZATION
      );
      expect(isUsernameTaken).toHaveBeenCalledWith({
        organizationId: ORG_ID,
        username: "taken",
        excludeUserId: 1,
      });
      expect(disableByFrom).not.toHaveBeenCalled();
    });

    it("rejects a missing organization", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: ORG_ID });

      await expectRejection(
        service.addMember({ organizationId: 999, userId: 1, role: "MEMBER" }),
        ErrorCode.NotFound,
        "organization_not_found"
      );
    });

    it("rejects a missing user", async () => {
      await expectRejection(
        service.addMember({ organizationId: ORG_ID, userId: 999, role: "MEMBER" }),
        ErrorCode.NotFound,
        "user_not_found"
      );
    });

    it("keeps the existing role when re-adding a member", async () => {
      membershipRepository.seedUser({ id: 1, username: "alice", organizationId: ORG_ID });
      membershipRepository.seedProfile({ userId: 1, organizationId: ORG_ID, username: "alice" });
      membershipRepository.seedMembership({ userId: 1, teamId: ORG_ID, role: "OWNER", accepted: false });

      const result = await service.addMember({ organizationId: ORG_ID, userId: 1, role: "MEMBER" });

      expect(result.role).toBe("OWNER");
      expect(membershipRepository.memberships).toEqual([
        { userId: 1, teamId: ORG_ID, role: "OWNER", accepted: true },
      ]);
      expect(membershipRepository.profiles).toHaveLength(1);
    });
  });

  describe("setRole", () => {
    const OWNER_ID = 1;
    const ADMIN_ID = 2;
    const MEMBER_ID = 3;

    beforeEach(() => {
      const seeded: [number, OrganizationRoleDto][] = [
        [OWNER_ID, "OWNER"],
        [ADMIN_ID, "ADMIN"],
        [MEMBER_ID, "MEMBER"],
      ];
      for (const [userId, role] of seeded) {
        membershipRepository.seedUser({ id: userId, organizationId: ORG_ID });
        membershipRepository.seedMembership({ userId, teamId: ORG_ID, role });
      }
    });

    function setRole(actorUserId: number, userId: number, role: OrganizationRoleDto) {
      return service.setRole({ organizationId: ORG_ID, actorUserId, userId, role });
    }

    it("lets an admin grant ADMIN and MEMBER", async () => {
      await expect(setRole(ADMIN_ID, MEMBER_ID, "ADMIN")).resolves.toEqual({
        userId: MEMBER_ID,
        role: "ADMIN",
      });
      await expect(setRole(ADMIN_ID, MEMBER_ID, "MEMBER")).resolves.toEqual({
        userId: MEMBER_ID,
        role: "MEMBER",
      });
      expect(await service.getRole(MEMBER_ID, ORG_ID)).toBe("MEMBER");
    });

    it("forbids an admin from granting OWNER", async () => {
      await expectRejection(setRole(ADMIN_ID, MEMBER_ID, "OWNER"), ErrorCode.Forbidden, FORBIDDEN_OWNER);
    });

    it("forbids an admin from demoting an owner", async () => {
      await expectRejection(setRole(ADMIN_ID, OWNER_ID, "ADMIN"), ErrorCode.Forbidden, FORBIDDEN_OWNER);
    });

    it("lets an owner grant OWNER", async () => {
      await expect(setRole(OWNER_ID, ADMIN_ID, "OWNER")).resolves.toEqual({
        userId: ADMIN_ID,
        role: "OWNER",
      });
      expect(await membershipRepository.countOwners(ORG_ID)).toBe(2);
    });

    it("refuses to demote the last owner", async () => {
      await expectRejection(
        setRole(OWNER_ID, OWNER_ID, "ADMIN"),
        ErrorCode.PreconditionFailed,
        "organization_must_keep_one_owner"
      );
      expect(await service.getRole(OWNER_ID, ORG_ID)).toBe("OWNER");
    });

    it("lets a second owner be demoted", async () => {
      membershipRepository.seedMembership({ userId: ADMIN_ID, teamId: ORG_ID, role: "OWNER" });

      await expect(setRole(OWNER_ID, ADMIN_ID, "MEMBER")).resolves.toEqual({
        userId: ADMIN_ID,
        role: "MEMBER",
      });
    });

    it("forbids a MEMBER actor", async () => {
      await expectRejection(setRole(MEMBER_ID, ADMIN_ID, "MEMBER"), ErrorCode.Forbidden, FORBIDDEN_CHANGE);
    });

    it("forbids an actor who is not a member", async () => {
      await expectRejection(setRole(999, MEMBER_ID, "ADMIN"), ErrorCode.Forbidden, FORBIDDEN_CHANGE);
    });

    it("rejects a missing target member", async () => {
      await expectRejection(
        setRole(OWNER_ID, 999, "ADMIN"),
        ErrorCode.NotFound,
        "organization_member_not_found"
      );
    });

    it("logs the role change with ids only", async () => {
      await setRole(OWNER_ID, MEMBER_ID, "ADMIN");

      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.role", {
        action: "organization.member.role",
        actorUserId: OWNER_ID,
        organizationId: ORG_ID,
        userId: MEMBER_ID,
        role: "ADMIN",
      });
    });

    it("returns without writing when the role is unchanged", async () => {
      await expect(setRole(OWNER_ID, ADMIN_ID, "ADMIN")).resolves.toEqual({
        userId: ADMIN_ID,
        role: "ADMIN",
      });
      expect(membershipRepository.updateRoleCalls).toBe(0);
    });
  });

  describe("getRole", () => {
    it("returns the member's role or null", async () => {
      membershipRepository.seedMembership({ userId: 1, teamId: ORG_ID, role: "ADMIN" });

      expect(await service.getRole(1, ORG_ID)).toBe("ADMIN");
      expect(await service.getRole(2, ORG_ID)).toBeNull();
    });
  });

  describe("listMembers", () => {
    const ACTOR_ID = 1;

    function seedMember(params: {
      id: number;
      name?: string | null;
      username?: string | null;
      email?: string;
      role?: OrganizationRoleDto;
      accepted?: boolean;
      organizationId?: number;
    }) {
      const organizationId = params.organizationId ?? ORG_ID;
      membershipRepository.seedUser({
        id: params.id,
        name: params.name,
        username: params.username,
        email: params.email,
        organizationId,
      });
      membershipRepository.seedMembership({
        userId: params.id,
        teamId: organizationId,
        role: params.role ?? "MEMBER",
        accepted: params.accepted,
      });
    }

    beforeEach(() => {
      seedMember({ id: ACTOR_ID, name: "Alice", username: "alice", email: "alice@acme.com", role: "OWNER" });
    });

    it("lets any accepted member list members, including pending invitees", async () => {
      seedMember({
        id: 2,
        name: null,
        username: null,
        email: "bob@acme.com",
        role: "ADMIN",
        accepted: false,
      });
      seedMember({ id: 3, organizationId: OTHER_ORG_ID });

      const result = await service.listMembers({ organizationId: ORG_ID, actorUserId: ACTOR_ID });

      expect(result).toEqual({
        items: [
          {
            userId: ACTOR_ID,
            name: "Alice",
            email: "alice@acme.com",
            username: "alice",
            avatarUrl: null,
            bio: null,
            role: "OWNER",
            accepted: true,
          },
          {
            userId: 2,
            name: null,
            email: "bob@acme.com",
            username: null,
            avatarUrl: null,
            bio: null,
            role: "ADMIN",
            accepted: false,
          },
        ],
        nextCursor: undefined,
      });
    });

    it("maps legacy data: avatar URLs to null and keeps regular avatar URLs and bios", async () => {
      membershipRepository.seedUser({
        id: 2,
        organizationId: ORG_ID,
        avatarUrl: "data:image/png;base64,AAAA",
        bio: "Hi",
      });
      membershipRepository.seedMembership({ userId: 2, teamId: ORG_ID, role: "MEMBER" });
      membershipRepository.seedUser({ id: 3, organizationId: ORG_ID, avatarUrl: "https://acme.com/a.png" });
      membershipRepository.seedMembership({ userId: 3, teamId: ORG_ID, role: "MEMBER" });

      const result = await service.listMembers({ organizationId: ORG_ID, actorUserId: ACTOR_ID });

      expect(result.items.find((item) => item.userId === 2)).toMatchObject({ avatarUrl: null, bio: "Hi" });
      expect(result.items.find((item) => item.userId === 3)?.avatarUrl).toBe("https://acme.com/a.png");
    });

    it("allows a plain member to list members", async () => {
      seedMember({ id: 2, role: "MEMBER" });

      const result = await service.listMembers({ organizationId: ORG_ID, actorUserId: 2 });

      expect(result.items.map((item) => item.userId)).toEqual([ACTOR_ID, 2]);
    });

    it("searches name, email and username case-insensitively", async () => {
      seedMember({ id: 2, name: "Bobby Tables", username: "bt", email: "b@acme.com" });
      seedMember({ id: 3, name: "Carol", username: "ROBERTA", email: "c@acme.com" });
      seedMember({ id: 4, name: "Dave", username: "dave", email: "BOB@globex.com" });
      seedMember({ id: 5, name: "Eve", username: "eve", email: "eve@acme.com" });

      const byName = await service.listMembers({
        organizationId: ORG_ID,
        actorUserId: ACTOR_ID,
        search: "BOB",
      });
      const byUsername = await service.listMembers({
        organizationId: ORG_ID,
        actorUserId: ACTOR_ID,
        search: "robert",
      });

      expect(byName.items.map((item) => item.userId)).toEqual([2, 4]);
      expect(byUsername.items.map((item) => item.userId)).toEqual([3]);
    });

    it("pages through members with a cursor", async () => {
      seedMember({ id: 2 });
      seedMember({ id: 3 });

      const first = await service.listMembers({ organizationId: ORG_ID, actorUserId: ACTOR_ID, limit: 2 });
      expect(first.items.map((item) => item.userId)).toEqual([ACTOR_ID, 2]);
      expect(first.nextCursor).toBeDefined();

      const second = await service.listMembers({
        organizationId: ORG_ID,
        actorUserId: ACTOR_ID,
        limit: 2,
        cursor: first.nextCursor,
      });
      expect(second.items.map((item) => item.userId)).toEqual([3]);
      expect(second.nextCursor).toBeUndefined();
    });

    it("clamps the limit to between 1 and 100, defaulting to 50", async () => {
      const listMembers = vi.spyOn(membershipRepository, "listMembers");

      await service.listMembers({ organizationId: ORG_ID, actorUserId: ACTOR_ID });
      await service.listMembers({ organizationId: ORG_ID, actorUserId: ACTOR_ID, limit: 500 });
      await service.listMembers({ organizationId: ORG_ID, actorUserId: ACTOR_ID, limit: 0 });

      expect(listMembers.mock.calls.map(([params]) => params.limit)).toEqual([50, 100, 1]);
    });

    it("hides the organization from non-members", async () => {
      seedMember({ id: 2, organizationId: OTHER_ORG_ID });

      await expectRejection(
        service.listMembers({ organizationId: ORG_ID, actorUserId: 2 }),
        ErrorCode.NotFound,
        "organization_not_found"
      );
    });

    it("hides the organization from pending invitees", async () => {
      seedMember({ id: 2, role: "ADMIN", accepted: false });

      await expectRejection(
        service.listMembers({ organizationId: ORG_ID, actorUserId: 2 }),
        ErrorCode.NotFound,
        "organization_not_found"
      );
    });
  });

  describe("listTeams", () => {
    function seedActor(id: number, role: OrganizationRoleDto, accepted = true) {
      membershipRepository.seedUser({ id, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: id, teamId: ORG_ID, role, accepted });
    }

    beforeEach(() => {
      membershipRepository.seedTeam({ id: ORG_ID, parentId: null, isOrganization: true });
      membershipRepository.seedTeam({ id: 101, parentId: ORG_ID, name: "Engineering", slug: "eng" });
      membershipRepository.seedTeam({ id: 102, parentId: ORG_ID, name: "Sales", slug: "sales" });
      membershipRepository.seedTeam({ id: 201, parentId: OTHER_ORG_ID });
      membershipRepository.seedMembership({ userId: 50, teamId: 101, role: "MEMBER" });
      membershipRepository.seedMembership({ userId: 51, teamId: 101, role: "MEMBER", accepted: false });
    });

    it.each<OrganizationRoleDto>([
      "OWNER",
      "ADMIN",
    ])("shows a %s every sub-team, including ones they are not in", async (role) => {
      seedActor(1, role);
      membershipRepository.seedMembership({ userId: 1, teamId: 102, role: "MEMBER" });
      const listTeams = vi.spyOn(membershipRepository, "listTeams");

      const result = await service.listTeams({ organizationId: ORG_ID, actorUserId: 1 });

      expect(listTeams.mock.calls[0][0].memberUserId).toBeUndefined();
      expect(result).toEqual({
        items: [
          { teamId: 101, name: "Engineering", slug: "eng", memberCount: 1, viewerIsMember: false },
          { teamId: 102, name: "Sales", slug: "sales", memberCount: 1, viewerIsMember: true },
        ],
        nextCursor: undefined,
      });
    });

    it("shows a plain member only the teams they belong to", async () => {
      seedActor(2, "MEMBER");
      membershipRepository.seedMembership({ userId: 2, teamId: 102, role: "MEMBER" });
      const listTeams = vi.spyOn(membershipRepository, "listTeams");

      const result = await service.listTeams({ organizationId: ORG_ID, actorUserId: 2, search: "SAL" });

      expect(listTeams).toHaveBeenCalledWith({
        organizationId: ORG_ID,
        viewerUserId: 2,
        memberUserId: 2,
        search: "SAL",
        cursor: undefined,
        limit: 50,
      });
      expect(result.items.map((item) => item.teamId)).toEqual([102]);
    });

    it("hides the organization from non-members and pending invitees", async () => {
      seedActor(3, "ADMIN", false);

      for (const actorUserId of [3, 4]) {
        await expectRejection(
          service.listTeams({ organizationId: ORG_ID, actorUserId }),
          ErrorCode.NotFound,
          "organization_not_found"
        );
      }
    });
  });

  describe("findMembershipCandidate", () => {
    it("returns the seeded user", async () => {
      membershipRepository.seedUser({
        id: 1,
        username: "alice",
        email: "alice@acme.com",
        organizationId: ORG_ID,
      });

      expect(await service.findMembershipCandidate(1)).toEqual({
        id: 1,
        username: "alice",
        email: "alice@acme.com",
        organizationId: ORG_ID,
      });
    });

    it("returns null for an unknown user", async () => {
      expect(await service.findMembershipCandidate(999)).toBeNull();
    });
  });

  describe("removeMember", () => {
    const OWNER_ID = 1;
    const ADMIN_ID = 2;
    const MEMBER_ID = 3;

    beforeEach(() => {
      const seeded: [number, OrganizationRoleDto][] = [
        [OWNER_ID, "OWNER"],
        [ADMIN_ID, "ADMIN"],
        [MEMBER_ID, "MEMBER"],
      ];
      for (const [userId, role] of seeded) {
        membershipRepository.seedUser({ id: userId, organizationId: ORG_ID });
        membershipRepository.seedMembership({ userId, teamId: ORG_ID, role });
        membershipRepository.seedProfile({ userId, organizationId: ORG_ID, username: `user${userId}` });
      }
    });

    function removeMember(
      actorUserId: number,
      userId: number,
      organizationId = ORG_ID,
      newUsername?: string
    ) {
      return service.removeMember({ organizationId, actorUserId, userId, newUsername });
    }

    it("moves the member to the default organization", async () => {
      await expect(removeMember(ADMIN_ID, MEMBER_ID)).resolves.toEqual({ userId: MEMBER_ID });

      expect(moveUser).toHaveBeenCalledWith(
        { userId: MEMBER_ID, toOrganizationId: DEFAULT_ORG_ID, newUsername: undefined },
        ADMIN_ID,
        { allowMissingUsername: true }
      );
      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.remove", {
        action: "organization.member.remove",
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        userId: MEMBER_ID,
        toOrganizationId: DEFAULT_ORG_ID,
      });
    });

    it("passes a new username through to the move", async () => {
      await removeMember(ADMIN_ID, MEMBER_ID, ORG_ID, "fresh-name");

      expect(moveUser).toHaveBeenCalledWith(
        { userId: MEMBER_ID, toOrganizationId: DEFAULT_ORG_ID, newUsername: "fresh-name" },
        ADMIN_ID,
        { allowMissingUsername: true }
      );
    });

    it("reports a username taken in the default organization", async () => {
      moveUser.mockRejectedValue(ErrorWithCode.Factory.Conflict("username_taken_in_target_organization"));

      await expectRejection(
        removeMember(ADMIN_ID, MEMBER_ID),
        ErrorCode.Conflict,
        "username_taken_in_default_organization"
      );
      expect(mockLogInfo).not.toHaveBeenCalledWith("organization.member.remove", expect.anything());
    });

    it.each([
      [ErrorCode.BadRequest, "invalid_username"],
      [ErrorCode.Conflict, "move_conflict"],
    ])("rethrows other move errors unchanged (%s %s)", async (code, message) => {
      const error = new ErrorWithCode(code, message);
      moveUser.mockRejectedValue(error);

      await expect(removeMember(ADMIN_ID, MEMBER_ID)).rejects.toBe(error);
    });

    it("forbids a MEMBER actor", async () => {
      await expectRejection(
        removeMember(MEMBER_ID, ADMIN_ID),
        ErrorCode.Forbidden,
        "organization_only_managers_can_manage_members"
      );
      expect(moveUser).not.toHaveBeenCalled();
    });

    it("forbids an admin from removing an owner", async () => {
      await expectRejection(
        removeMember(ADMIN_ID, OWNER_ID),
        ErrorCode.Forbidden,
        "organization_only_owners_can_remove_owner"
      );
      expect(moveUser).not.toHaveBeenCalled();
    });

    it("refuses to remove the last owner", async () => {
      await expectRejection(
        removeMember(OWNER_ID, OWNER_ID),
        ErrorCode.PreconditionFailed,
        "organization_must_keep_one_owner"
      );
      expect(moveUser).not.toHaveBeenCalled();
    });

    it("lets a pending owner invite be withdrawn", async () => {
      membershipRepository.seedUser({ id: 4, username: null, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: 4, teamId: ORG_ID, role: "OWNER", accepted: false });

      await expect(removeMember(OWNER_ID, 4)).resolves.toEqual({ userId: 4 });
      expect(moveUser).toHaveBeenCalledWith(
        { userId: 4, toOrganizationId: DEFAULT_ORG_ID, newUsername: undefined },
        OWNER_ID,
        { allowMissingUsername: true }
      );
    });

    it("refuses a member whose user belongs to another organization", async () => {
      membershipRepository.seedUser({ id: MEMBER_ID, organizationId: OTHER_ORG_ID });

      await expectRejection(
        removeMember(ADMIN_ID, MEMBER_ID),
        ErrorCode.PreconditionFailed,
        "member_not_in_organization"
      );
      expect(moveUser).not.toHaveBeenCalled();
    });

    it("refuses removal from the default organization", async () => {
      membershipRepository.seedMembership({ userId: ADMIN_ID, teamId: DEFAULT_ORG_ID, role: "ADMIN" });

      await expectRejection(
        removeMember(ADMIN_ID, MEMBER_ID, DEFAULT_ORG_ID),
        ErrorCode.PreconditionFailed,
        "organization_cannot_remove_from_default"
      );
      expect(moveUser).not.toHaveBeenCalled();
    });

    it("refuses removal when the default organization is missing", async () => {
      service = new OrganizationMembershipService(
        {
          organizationMembershipRepository: membershipRepository,
          organizationRepository,
          organizationsConfig: { defaultDomain: null },
          userRepository,
          teamInviteService: { sendInvite },
          tempOrgRedirectRepository: { disableByFrom, updateToUrl },
          organizationMoveService: { moveUser },
          organizationUrlService: { getBaseUrl },
          assignAllTeamMembersHostService: { addMemberToTeams },
        },
        uploadAvatar
      );

      await expectRejection(
        removeMember(ADMIN_ID, MEMBER_ID),
        ErrorCode.PreconditionFailed,
        "default_organization_not_found"
      );
      expect(moveUser).not.toHaveBeenCalled();
    });

    it("rejects an unknown member", async () => {
      await expectRejection(removeMember(ADMIN_ID, 999), ErrorCode.NotFound, "organization_member_not_found");
      expect(moveUser).not.toHaveBeenCalled();
    });
  });

  describe("inviteMember", () => {
    const OWNER_ID = 1;
    const ADMIN_ID = 2;
    const MEMBER_ID = 3;

    beforeEach(() => {
      membershipRepository.seedMembership({ userId: OWNER_ID, teamId: ORG_ID, role: "OWNER" });
      membershipRepository.seedMembership({ userId: ADMIN_ID, teamId: ORG_ID, role: "ADMIN" });
      membershipRepository.seedMembership({ userId: MEMBER_ID, teamId: ORG_ID, role: "MEMBER" });
    });

    function invite(actorUserId: number, role: OrganizationRoleDto = "MEMBER", email = " New@Acme.com ") {
      return service.inviteMember({ organizationId: ORG_ID, actorUserId, actorName: "Ada", email, role });
    }

    function seedInvitee(overrides: Partial<Invitee> = {}): Invitee {
      const invitee: Invitee = {
        id: 5,
        email: "new@acme.com",
        name: "Bob",
        locale: "de",
        organizationId: ORG_ID,
        username: "bob",
        hasPassword: true,
        ...overrides,
      };
      membershipRepository.seedUser(invitee);
      userRepository.findInviteeByEmail.mockResolvedValue(invitee);
      return invitee;
    }

    function expectInviteSent(locale: string, isExistingUser: boolean) {
      expect(sendInvite).toHaveBeenCalledWith({
        teamId: ORG_ID,
        teamName: "Acme",
        email: "new@acme.com",
        inviterName: "Ada",
        locale,
        isExistingUser,
        isOrganization: true,
      });
    }

    it("creates a pending user for an unknown email and sends the org invite", async () => {
      await expect(invite(ADMIN_ID, "ADMIN")).resolves.toEqual({ invited: true });

      expect(userRepository.findInviteeByEmail).toHaveBeenCalledWith({ email: "new@acme.com" });
      expect(userRepository.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith({
        email: "new@acme.com",
        teamId: ORG_ID,
        role: "ADMIN",
        organizationId: ORG_ID,
      });
      expectInviteSent("pl", false);
      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.invite", {
        action: "organization.member.invite",
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        targetUserId: 77,
        role: "ADMIN",
      });
      expect(JSON.stringify(mockLogInfo.mock.calls)).not.toContain("acme.com");
    });

    it("rejects plain members", async () => {
      await expectRejection(
        invite(MEMBER_ID),
        ErrorCode.Forbidden,
        "organization_only_managers_can_manage_members"
      );
    });

    it("forbids an admin from inviting an owner", async () => {
      await expectRejection(invite(ADMIN_ID, "OWNER"), ErrorCode.Forbidden, FORBIDDEN_OWNER);
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("lets an owner invite an owner", async () => {
      await expect(invite(OWNER_ID, "OWNER")).resolves.toEqual({ invited: true });
    });

    it("rejects a missing organization", async () => {
      vi.spyOn(organizationRepository, "findById").mockResolvedValue(null);

      await expectRejection(invite(ADMIN_ID), ErrorCode.NotFound, "organization_not_found");
    });

    it.each(["   ", "not-an-email"])("rejects the invalid email %j", async (email) => {
      await expectRejection(
        invite(ADMIN_ID, "MEMBER", email),
        ErrorCode.BadRequest,
        "organization_invalid_invite_email"
      );
      expect(userRepository.findInviteeByEmail).not.toHaveBeenCalled();
    });

    it("rejects a user from another organization", async () => {
      seedInvitee({ organizationId: OTHER_ORG_ID });

      await expectRejection(invite(ADMIN_ID), ErrorCode.Conflict, "user_belongs_to_another_organization");
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("rejects an existing member", async () => {
      seedInvitee({ organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: 5, teamId: ORG_ID, role: "MEMBER" });

      await expectRejection(invite(ADMIN_ID), ErrorCode.Conflict, "user_is_already_a_member");
    });

    it("resends the invite for a pending membership without changing it", async () => {
      seedInvitee({ hasPassword: false, locale: null });
      membershipRepository.seedMembership({ userId: 5, teamId: ORG_ID, role: "ADMIN", accepted: false });
      const createPendingMembership = vi.spyOn(membershipRepository, "createPendingMembership");

      await invite(ADMIN_ID);

      expect(createPendingMembership).not.toHaveBeenCalled();
      expect(await membershipRepository.findMembership({ organizationId: ORG_ID, userId: 5 })).toEqual({
        role: "ADMIN",
        accepted: false,
      });
      expectInviteSent("en", false);
    });

    it("adds a user with a username straight away and notifies them", async () => {
      seedInvitee();

      await invite(ADMIN_ID, "ADMIN");

      expect(await service.getRole(5, ORG_ID)).toBe("ADMIN");
      expect(membershipRepository.profiles).toContainEqual({
        userId: 5,
        organizationId: ORG_ID,
        username: "bob",
      });
      expectInviteSent("de", true);
    });

    it("creates a pending membership for a username-less user", async () => {
      seedInvitee({ username: null });

      await invite(ADMIN_ID);

      expect(await membershipRepository.findMembership({ organizationId: ORG_ID, userId: 5 })).toEqual({
        role: "MEMBER",
        accepted: false,
      });
      expect(membershipRepository.profiles).toEqual([]);
      expectInviteSent("de", true);
    });
  });

  describe("inviteOwner", () => {
    it("invites an unknown email as OWNER without any actor membership", async () => {
      await expect(
        service.inviteOwner({
          organizationId: ORG_ID,
          email: " New@Acme.com ",
          inviterName: "Instance Admin",
        })
      ).resolves.toEqual({ invited: true });

      expect(userRepository.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith({
        email: "new@acme.com",
        teamId: ORG_ID,
        role: "OWNER",
        organizationId: ORG_ID,
      });
      expect(sendInvite).toHaveBeenCalledWith({
        teamId: ORG_ID,
        teamName: "Acme",
        email: "new@acme.com",
        inviterName: "Instance Admin",
        locale: "pl",
        isExistingUser: false,
        isOrganization: true,
      });
      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.invite", {
        action: "organization.member.invite",
        actorUserId: null,
        organizationId: ORG_ID,
        targetUserId: 77,
        role: "OWNER",
      });
    });
  });

  describe("resendInvite", () => {
    const OWNER_ID = 1;
    const ADMIN_ID = 2;
    const MEMBER_ID = 3;
    const INVITEE_ID = 5;

    beforeEach(() => {
      membershipRepository.seedMembership({ userId: OWNER_ID, teamId: ORG_ID, role: "OWNER" });
      membershipRepository.seedMembership({ userId: ADMIN_ID, teamId: ORG_ID, role: "ADMIN" });
      membershipRepository.seedMembership({ userId: MEMBER_ID, teamId: ORG_ID, role: "MEMBER" });
    });

    function seedPendingInvitee(role: OrganizationRoleDto = "MEMBER", organizationId = ORG_ID) {
      membershipRepository.seedUser({ id: INVITEE_ID, email: "bob@acme.com", organizationId });
      membershipRepository.seedMembership({ userId: INVITEE_ID, teamId: ORG_ID, role, accepted: false });
      userRepository.findInviteeByEmail.mockResolvedValue({
        id: INVITEE_ID,
        email: "bob@acme.com",
        name: "Bob",
        locale: "de",
        organizationId,
        username: null,
        hasPassword: true,
      });
    }

    function resend(actorUserId: number, userId = INVITEE_ID) {
      return service.resendInvite({ organizationId: ORG_ID, actorUserId, actorName: "Ada", userId });
    }

    it("resends the org invite with a renewed token and logs ids only", async () => {
      seedPendingInvitee();

      await expect(resend(ADMIN_ID)).resolves.toEqual({ resent: true });

      expect(userRepository.findInviteeByEmail).toHaveBeenCalledWith({ email: "bob@acme.com" });
      expect(sendInvite).toHaveBeenCalledWith({
        teamId: ORG_ID,
        teamName: "Acme",
        email: "bob@acme.com",
        inviterName: "Ada",
        locale: "de",
        isExistingUser: true,
        isOrganization: true,
        renewToken: true,
      });
      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.invite.resend", {
        action: "organization.member.invite.resend",
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        targetUserId: INVITEE_ID,
      });
      expect(JSON.stringify(mockLogInfo.mock.calls)).not.toContain("acme.com");
    });

    it("falls back to English and a new-user invite for a passwordless invitee without a locale", async () => {
      seedPendingInvitee();
      userRepository.findInviteeByEmail.mockResolvedValue({
        id: INVITEE_ID,
        email: "bob@acme.com",
        name: null,
        locale: null,
        organizationId: ORG_ID,
        username: null,
        hasPassword: false,
      });

      await resend(ADMIN_ID);

      expect(sendInvite).toHaveBeenCalledWith(
        expect.objectContaining({ locale: "en", isExistingUser: false, renewToken: true })
      );
    });

    it("forbids a plain member", async () => {
      seedPendingInvitee();

      await expectRejection(
        resend(MEMBER_ID),
        ErrorCode.Forbidden,
        "organization_only_managers_can_manage_members"
      );
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("forbids an admin from resending an owner invite", async () => {
      seedPendingInvitee("OWNER");

      await expectRejection(resend(ADMIN_ID), ErrorCode.Forbidden, FORBIDDEN_OWNER);
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("lets an owner resend an owner invite", async () => {
      seedPendingInvitee("OWNER");

      await expect(resend(OWNER_ID)).resolves.toEqual({ resent: true });
    });

    it("rejects an accepted membership", async () => {
      seedPendingInvitee();
      membershipRepository.seedMembership({ userId: INVITEE_ID, teamId: ORG_ID, role: "MEMBER" });

      await expectRejection(resend(ADMIN_ID), ErrorCode.Conflict, "organization_invitation_not_pending");
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("rejects a user without a membership", async () => {
      await expectRejection(resend(ADMIN_ID, 404), ErrorCode.NotFound, "organization_member_not_found");
    });

    it("rejects a pending invitee whose user belongs to another organization", async () => {
      seedPendingInvitee("MEMBER", OTHER_ORG_ID);

      await expectRejection(resend(ADMIN_ID), ErrorCode.NotFound, "organization_member_not_found");
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("rejects a missing organization", async () => {
      seedPendingInvitee();
      vi.spyOn(organizationRepository, "findById").mockResolvedValue(null);

      await expectRejection(resend(ADMIN_ID), ErrorCode.NotFound, "organization_not_found");
    });
  });

  describe("resendOwnerInvite", () => {
    const ACTOR_ID = 99;
    const OWNER_ID = 1;

    function seedPendingOwner(role: OrganizationRoleDto = "OWNER") {
      membershipRepository.seedUser({ id: OWNER_ID, email: "owner@acme.com", organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: OWNER_ID, teamId: ORG_ID, role, accepted: false });
      userRepository.findInviteeByEmail.mockResolvedValue({
        id: OWNER_ID,
        email: "owner@acme.com",
        name: null,
        locale: "pl",
        organizationId: ORG_ID,
        username: null,
        hasPassword: false,
      });
    }

    function resend(organizationId = ORG_ID) {
      return service.resendOwnerInvite({
        organizationId,
        userId: OWNER_ID,
        actorUserId: ACTOR_ID,
        inviterName: "Instance Admin",
      });
    }

    it("resends a pending owner invite without any actor membership", async () => {
      seedPendingOwner();

      await expect(resend()).resolves.toEqual({ resent: true });

      expect(sendInvite).toHaveBeenCalledWith({
        teamId: ORG_ID,
        teamName: "Acme",
        email: "owner@acme.com",
        inviterName: "Instance Admin",
        locale: "pl",
        isExistingUser: false,
        isOrganization: true,
        renewToken: true,
      });
      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.invite.resend", {
        action: "organization.member.invite.resend",
        actorUserId: ACTOR_ID,
        organizationId: ORG_ID,
        targetUserId: OWNER_ID,
      });
    });

    it("refuses a pending invite that is not for an owner", async () => {
      seedPendingOwner("ADMIN");

      await expectRejection(resend(), ErrorCode.PreconditionFailed, "organization_member_not_owner");
      expect(sendInvite).not.toHaveBeenCalled();
    });

    it("rejects an accepted owner", async () => {
      membershipRepository.seedUser({ id: OWNER_ID, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: OWNER_ID, teamId: ORG_ID, role: "OWNER" });

      await expectRejection(resend(), ErrorCode.Conflict, "organization_invitation_not_pending");
    });

    it("rejects a user without a membership", async () => {
      await expectRejection(resend(), ErrorCode.NotFound, "organization_member_not_found");
    });

    it("rejects an unknown organization", async () => {
      await expectRejection(resend(404), ErrorCode.NotFound, "organization_not_found");
    });
  });

  describe("listPendingOwners", () => {
    it("returns only the pending owner invites of the organization", async () => {
      membershipRepository.seedUser({ id: 1, name: "Ann", email: "ann@acme.com", organizationId: ORG_ID });
      membershipRepository.seedUser({ id: 2, email: "bo@acme.com", organizationId: ORG_ID });
      membershipRepository.seedUser({ id: 3, organizationId: ORG_ID });
      membershipRepository.seedUser({ id: 4, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: 1, teamId: ORG_ID, role: "OWNER", accepted: false });
      membershipRepository.seedMembership({ userId: 2, teamId: ORG_ID, role: "OWNER", accepted: false });
      membershipRepository.seedMembership({ userId: 3, teamId: ORG_ID, role: "OWNER" });
      membershipRepository.seedMembership({ userId: 4, teamId: ORG_ID, role: "ADMIN", accepted: false });
      membershipRepository.seedMembership({
        userId: 4,
        teamId: OTHER_ORG_ID,
        role: "OWNER",
        accepted: false,
      });

      await expect(service.listPendingOwners(ORG_ID)).resolves.toEqual([
        { userId: 1, name: "Ann", email: "ann@acme.com" },
        { userId: 2, name: null, email: "bo@acme.com" },
      ]);
    });

    it("returns an empty list when no owner invite is pending", async () => {
      await expect(service.listPendingOwners(ORG_ID)).resolves.toEqual([]);
    });
  });

  describe("assertUserCanBeDeleted", () => {
    function seedMember(userId: number, role: OrganizationRoleDto, accepted = true) {
      membershipRepository.seedUser({ id: userId, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId, teamId: ORG_ID, role, accepted });
    }

    it("refuses deleting the last accepted owner", async () => {
      seedMember(1, "OWNER");
      seedMember(2, "ADMIN");

      await expectRejection(
        service.assertUserCanBeDeleted(1),
        ErrorCode.PreconditionFailed,
        "organization_last_owner_cannot_be_deleted"
      );
    });

    it("refuses deleting the last pending owner of an organization without an accepted owner", async () => {
      seedMember(1, "OWNER", false);

      await expectRejection(
        service.assertUserCanBeDeleted(1),
        ErrorCode.PreconditionFailed,
        "organization_last_owner_cannot_be_deleted"
      );
    });

    it("allows deleting one of several owners", async () => {
      seedMember(1, "OWNER");
      seedMember(2, "OWNER");

      await expect(service.assertUserCanBeDeleted(1)).resolves.toBeUndefined();
    });

    it("allows deleting a non-owner, a user without a membership or an unknown user", async () => {
      seedMember(1, "OWNER");
      seedMember(2, "MEMBER");
      membershipRepository.seedUser({ id: 3, organizationId: ORG_ID });

      await expect(service.assertUserCanBeDeleted(2)).resolves.toBeUndefined();
      await expect(service.assertUserCanBeDeleted(3)).resolves.toBeUndefined();
      await expect(service.assertUserCanBeDeleted(404)).resolves.toBeUndefined();
    });

    it("only looks at the user's own organization", async () => {
      membershipRepository.seedUser({ id: 1, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: 1, teamId: OTHER_ORG_ID, role: "OWNER" });

      await expect(service.assertUserCanBeDeleted(1)).resolves.toBeUndefined();
    });
  });

  describe("demoteOwner", () => {
    const ACTOR_ID = 99;
    const OWNER_ID = 1;
    const SECOND_OWNER_ID = 2;

    function demote(userId: number, role: "ADMIN" | "MEMBER" = "ADMIN") {
      return service.demoteOwner({ organizationId: ORG_ID, userId, role, actorUserId: ACTOR_ID });
    }

    function seedOwner(userId: number, accepted = true) {
      membershipRepository.seedUser({ id: userId, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId, teamId: ORG_ID, role: "OWNER", accepted });
    }

    it.each([
      "ADMIN",
      "MEMBER",
    ] as const)("demotes one of several owners to %s and logs the actor", async (role) => {
      seedOwner(OWNER_ID);
      seedOwner(SECOND_OWNER_ID);

      await expect(demote(SECOND_OWNER_ID, role)).resolves.toEqual({ userId: SECOND_OWNER_ID, role });

      expect(await service.getRole(SECOND_OWNER_ID, ORG_ID)).toBe(role);
      expect(await service.getRole(OWNER_ID, ORG_ID)).toBe("OWNER");
      expect(mockLogInfo).toHaveBeenCalledWith("organization.owner.demote", {
        action: "organization.owner.demote",
        actorUserId: ACTOR_ID,
        organizationId: ORG_ID,
        userId: SECOND_OWNER_ID,
        role,
      });
    });

    it("refuses to demote the last accepted owner", async () => {
      seedOwner(OWNER_ID);
      seedOwner(SECOND_OWNER_ID, false);

      await expectRejection(
        demote(OWNER_ID),
        ErrorCode.PreconditionFailed,
        "organization_must_keep_one_owner"
      );
      expect(await service.getRole(OWNER_ID, ORG_ID)).toBe("OWNER");
    });

    it("demotes a pending owner invite while an accepted owner remains", async () => {
      seedOwner(OWNER_ID);
      seedOwner(SECOND_OWNER_ID, false);

      await demote(SECOND_OWNER_ID, "MEMBER");

      expect(
        await membershipRepository.findMembership({ organizationId: ORG_ID, userId: SECOND_OWNER_ID })
      ).toEqual({ role: "MEMBER", accepted: false });
    });

    it("refuses to demote the last pending owner invite of an organization without an accepted owner", async () => {
      seedOwner(OWNER_ID, false);

      await expectRejection(
        demote(OWNER_ID),
        ErrorCode.PreconditionFailed,
        "organization_must_keep_one_owner"
      );
      expect(membershipRepository.updateRoleCalls).toBe(0);
    });

    it("demotes one of several pending owner invites of an organization without an accepted owner", async () => {
      seedOwner(OWNER_ID, false);
      seedOwner(SECOND_OWNER_ID, false);

      await expect(demote(SECOND_OWNER_ID)).resolves.toEqual({ userId: SECOND_OWNER_ID, role: "ADMIN" });
    });

    it("refuses a member who is not an owner", async () => {
      membershipRepository.seedMembership({ userId: 3, teamId: ORG_ID, role: "ADMIN" });

      await expectRejection(demote(3), ErrorCode.PreconditionFailed, "organization_member_not_owner");
    });

    it("refuses a user without a membership", async () => {
      await expectRejection(demote(404), ErrorCode.NotFound, "organization_member_not_found");
    });
  });

  describe("grantOwner", () => {
    const USER_ID = 5;

    const ADMIN_USER_ID = 99;

    function grant() {
      return service.grantOwner({ organizationId: ORG_ID, userId: USER_ID, actorUserId: ADMIN_USER_ID });
    }

    it("promotes an accepted member to OWNER", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "MEMBER" });

      await expect(grant()).resolves.toEqual({ userId: USER_ID, role: "OWNER" });

      expect(await service.getRole(USER_ID, ORG_ID)).toBe("OWNER");
      expect(membershipRepository.updateRoleCalls).toBe(1);
      expect(mockLogInfo).toHaveBeenCalledWith("organization.owner.grant", {
        action: "organization.owner.grant",
        actorUserId: ADMIN_USER_ID,
        organizationId: ORG_ID,
        userId: USER_ID,
      });
    });

    it("leaves an existing owner untouched", async () => {
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "OWNER" });

      await expect(grant()).resolves.toEqual({ userId: USER_ID, role: "OWNER" });

      expect(membershipRepository.updateRoleCalls).toBe(0);
    });

    it("keeps the other owners' roles", async () => {
      membershipRepository.seedMembership({ userId: 1, teamId: ORG_ID, role: "OWNER" });
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "ADMIN" });

      await grant();

      expect(await membershipRepository.countOwners(ORG_ID)).toBe(2);
    });

    it("adds a user of the organization without a membership as OWNER", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: ORG_ID });

      await expect(grant()).resolves.toEqual({ userId: USER_ID, role: "OWNER" });

      expect(membershipRepository.memberships).toEqual([
        { userId: USER_ID, teamId: ORG_ID, role: "OWNER", accepted: true },
      ]);
      expect(membershipRepository.profiles).toEqual([
        { userId: USER_ID, organizationId: ORG_ID, username: "bob" },
      ]);
      expect(membershipRepository.updateRoleCalls).toBe(0);
    });

    it("accepts a pending MEMBER invite and raises it to OWNER", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: ORG_ID });
      membershipRepository.seedMembership({
        userId: USER_ID,
        teamId: ORG_ID,
        role: "MEMBER",
        accepted: false,
      });

      await expect(grant()).resolves.toEqual({ userId: USER_ID, role: "OWNER" });

      expect(await membershipRepository.findMembership({ organizationId: ORG_ID, userId: USER_ID })).toEqual({
        role: "OWNER",
        accepted: true,
      });
      expect(membershipRepository.updateRoleCalls).toBe(1);
    });

    it("rejects a user without a username", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: null, organizationId: ORG_ID });

      await expectRejection(grant(), ErrorCode.PreconditionFailed, "organization_owner_needs_username");
      expect(membershipRepository.memberships).toEqual([]);
    });

    it("rejects a user from another organization", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: OTHER_ORG_ID });

      await expectRejection(grant(), ErrorCode.PreconditionFailed, "owner_in_another_organization");
      expect(membershipRepository.memberships).toEqual([]);
    });

    it("rejects a missing user", async () => {
      await expectRejection(grant(), ErrorCode.NotFound, "organization_owner_not_found");
    });
  });

  describe("changeUsername", () => {
    const USER_ID = 5;
    const usernameOf = (userId: number) =>
      membershipRepository.users.find((user) => user.id === userId)?.username;

    it("renames both the user and the org profile of an accepted member", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "MEMBER" });
      membershipRepository.seedProfile({ userId: USER_ID, organizationId: ORG_ID, username: "bob" });

      await service.changeUsername({ userId: USER_ID, username: "robert" });

      expect(usernameOf(USER_ID)).toBe("robert");
      expect(membershipRepository.profiles).toEqual([
        { userId: USER_ID, organizationId: ORG_ID, username: "robert" },
      ]);
    });

    it("creates the org profile for an accepted member who had none", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: null, organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "MEMBER" });

      await service.changeUsername({ userId: USER_ID, username: "robert" });

      expect(usernameOf(USER_ID)).toBe("robert");
      expect(membershipRepository.profiles).toEqual([
        { userId: USER_ID, organizationId: ORG_ID, username: "robert" },
      ]);
    });

    it("renames a pending invitee without creating a profile", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: null, organizationId: ORG_ID });
      membershipRepository.seedMembership({
        userId: USER_ID,
        teamId: ORG_ID,
        role: "MEMBER",
        accepted: false,
      });

      await service.changeUsername({ userId: USER_ID, username: "robert" });

      expect(usernameOf(USER_ID)).toBe("robert");
      expect(membershipRepository.profiles).toEqual([]);
    });

    it("rejects a username taken in the organization and writes nothing", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "MEMBER" });
      membershipRepository.seedProfile({ userId: USER_ID, organizationId: ORG_ID, username: "bob" });
      membershipRepository.seedProfile({ userId: 6, organizationId: ORG_ID, username: "robert" });

      await expectRejection(
        service.changeUsername({ userId: USER_ID, username: "robert" }),
        ErrorCode.Conflict,
        USERNAME_TAKEN_IN_ORGANIZATION
      );
      expect(usernameOf(USER_ID)).toBe("bob");
      expect(membershipRepository.profiles).toEqual([
        { userId: USER_ID, organizationId: ORG_ID, username: "bob" },
        { userId: 6, organizationId: ORG_ID, username: "robert" },
      ]);
    });

    it("allows a username that is only taken in another organization", async () => {
      membershipRepository.seedUser({ id: USER_ID, username: "bob", organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: USER_ID, teamId: ORG_ID, role: "MEMBER" });
      membershipRepository.seedProfile({ userId: USER_ID, organizationId: ORG_ID, username: "bob" });
      membershipRepository.seedProfile({ userId: 6, organizationId: OTHER_ORG_ID, username: "robert" });

      await service.changeUsername({ userId: USER_ID, username: "robert" });

      expect(usernameOf(USER_ID)).toBe("robert");
      expect(membershipRepository.profiles).toContainEqual({
        userId: USER_ID,
        organizationId: ORG_ID,
        username: "robert",
      });
    });

    it("rejects an unknown user", async () => {
      await expectRejection(
        service.changeUsername({ userId: USER_ID, username: "robert" }),
        ErrorCode.NotFound,
        "user_not_found"
      );
    });
  });

  describe("updateMemberProfile", () => {
    const OWNER_ID = 1;
    const ADMIN_ID = 2;
    const MEMBER_ID = 3;
    const OTHER_ADMIN_ID = 4;
    const PNG = "data:image/png;base64,iVBORw0KGgo=";

    beforeEach(() => {
      membershipRepository.seedUser({ id: OWNER_ID, username: "owner", organizationId: ORG_ID });
      membershipRepository.seedUser({ id: ADMIN_ID, username: "admin", organizationId: ORG_ID });
      membershipRepository.seedUser({
        id: MEMBER_ID,
        username: "member",
        name: "Old Name",
        email: "member@acme.com",
        organizationId: ORG_ID,
      });
      membershipRepository.seedUser({ id: OTHER_ADMIN_ID, username: "admin2", organizationId: ORG_ID });
      membershipRepository.seedMembership({ userId: OWNER_ID, teamId: ORG_ID, role: "OWNER" });
      membershipRepository.seedMembership({ userId: ADMIN_ID, teamId: ORG_ID, role: "ADMIN" });
      membershipRepository.seedMembership({ userId: MEMBER_ID, teamId: ORG_ID, role: "MEMBER" });
      membershipRepository.seedMembership({ userId: OTHER_ADMIN_ID, teamId: ORG_ID, role: "ADMIN" });
    });

    function update(
      actorUserId: number,
      userId: number,
      fields: { name?: string; username?: string; bio?: string; avatar?: string | null } = { name: "New" }
    ) {
      return service.updateMemberProfile({ organizationId: ORG_ID, actorUserId, userId, ...fields });
    }

    function storedUser(id: number) {
      return membershipRepository.users.find((user) => user.id === id);
    }

    describe("permissions", () => {
      it("lets an owner edit another owner", async () => {
        membershipRepository.seedUser({ id: 5, username: "owner2", organizationId: ORG_ID });
        membershipRepository.seedMembership({ userId: 5, teamId: ORG_ID, role: "OWNER" });

        const result = await update(OWNER_ID, 5, { name: "Second Owner" });

        expect(result.name).toBe("Second Owner");
      });

      it("lets an admin edit another admin", async () => {
        const result = await update(ADMIN_ID, OTHER_ADMIN_ID, { name: "Other Admin" });

        expect(result.name).toBe("Other Admin");
      });

      it("lets an admin edit a member", async () => {
        const result = await update(ADMIN_ID, MEMBER_ID, { name: "Member" });

        expect(result.name).toBe("Member");
      });

      it("forbids an admin from editing an owner", async () => {
        await expectRejection(
          update(ADMIN_ID, OWNER_ID),
          ErrorCode.Forbidden,
          "organization_only_owners_can_edit_owner"
        );
        expect(storedUser(OWNER_ID)?.name).toBeNull();
      });

      it("forbids a plain member", async () => {
        await expectRejection(
          update(MEMBER_ID, ADMIN_ID),
          ErrorCode.Forbidden,
          "organization_only_managers_can_manage_members"
        );
      });

      it("hides the organization from a non-member actor", async () => {
        membershipRepository.seedUser({ id: 9, username: "outsider", organizationId: OTHER_ORG_ID });

        await expectRejection(update(9, MEMBER_ID), ErrorCode.NotFound, "organization_not_found");
      });

      it("sends managers to account settings for their own profile", async () => {
        await expectRejection(
          update(ADMIN_ID, ADMIN_ID),
          ErrorCode.Forbidden,
          "organization_edit_own_profile_in_account_settings"
        );
      });

      it("lets a manager edit a pending invitee in this organization", async () => {
        membershipRepository.seedUser({ id: 6, username: "pending", organizationId: ORG_ID });
        membershipRepository.seedMembership({ userId: 6, teamId: ORG_ID, role: "MEMBER", accepted: false });

        const result = await update(ADMIN_ID, 6, { name: "Invitee" });

        expect(result.name).toBe("Invitee");
        expect(result.accepted).toBe(false);
        expect(storedUser(6)?.name).toBe("Invitee");
      });

      it("renames a pending invitee without creating an org profile", async () => {
        membershipRepository.seedUser({ id: 6, username: null, organizationId: ORG_ID });
        membershipRepository.seedMembership({ userId: 6, teamId: ORG_ID, role: "MEMBER", accepted: false });

        await update(ADMIN_ID, 6, { username: "jane" });

        expect(storedUser(6)?.username).toBe("jane");
        expect(membershipRepository.profiles.filter((profile) => profile.userId === 6)).toHaveLength(0);
      });

      it("rejects a pending invitee whose user belongs to another organization", async () => {
        membershipRepository.seedUser({
          id: 6,
          username: "pending",
          name: "Before",
          organizationId: OTHER_ORG_ID,
        });
        membershipRepository.seedMembership({ userId: 6, teamId: ORG_ID, role: "MEMBER", accepted: false });

        await expectRejection(
          update(ADMIN_ID, 6),
          ErrorCode.PreconditionFailed,
          "member_not_in_organization"
        );
        expect(storedUser(6)?.name).toBe("Before");
      });

      it("forbids an admin from editing a pending owner invite", async () => {
        membershipRepository.seedUser({ id: 6, username: "pendingowner", organizationId: ORG_ID });
        membershipRepository.seedMembership({ userId: 6, teamId: ORG_ID, role: "OWNER", accepted: false });

        await expectRejection(
          update(ADMIN_ID, 6),
          ErrorCode.Forbidden,
          "organization_only_owners_can_edit_owner"
        );
        const result = await update(OWNER_ID, 6, { name: "Invited Owner" });
        expect(result.name).toBe("Invited Owner");
      });

      it("returns NotFound when there is no membership at all", async () => {
        membershipRepository.seedUser({ id: 6, username: "ghost", organizationId: ORG_ID });

        await expectRejection(update(ADMIN_ID, 6), ErrorCode.NotFound, "organization_member_not_found");
      });

      it("rejects a target whose user belongs to another organization", async () => {
        membershipRepository.seedUser({ id: 7, username: "moved", organizationId: OTHER_ORG_ID });
        membershipRepository.seedMembership({ userId: 7, teamId: ORG_ID, role: "MEMBER" });

        await expectRejection(
          update(ADMIN_ID, 7),
          ErrorCode.PreconditionFailed,
          "member_not_in_organization"
        );
      });
    });

    describe("name", () => {
      it("saves the trimmed name", async () => {
        await update(ADMIN_ID, MEMBER_ID, { name: "  Jane Doe  " });

        expect(storedUser(MEMBER_ID)?.name).toBe("Jane Doe");
      });

      it.each([["   "], ["a".repeat(51)]])("rejects an invalid name %j", async (name) => {
        await expectRejection(
          update(ADMIN_ID, MEMBER_ID, { name }),
          ErrorCode.BadRequest,
          "organization_member_name_invalid"
        );
        expect(storedUser(MEMBER_ID)?.name).toBe("Old Name");
      });

      it("accepts a name of exactly 50 characters", async () => {
        await update(ADMIN_ID, MEMBER_ID, { name: "a".repeat(50) });

        expect(storedUser(MEMBER_ID)?.name).toBe("a".repeat(50));
      });
    });

    describe("username", () => {
      it("rejects a username that slugify would rewrite", async () => {
        await expectRejection(
          update(ADMIN_ID, MEMBER_ID, { username: "Foo Bar", name: "New" }),
          ErrorCode.BadRequest,
          "invalid_username"
        );
        expect(storedUser(MEMBER_ID)?.username).toBe("member");
        expect(storedUser(MEMBER_ID)?.name).toBe("Old Name");
      });

      it("writes nothing when the username is taken", async () => {
        membershipRepository.seedProfile({ userId: ADMIN_ID, organizationId: ORG_ID, username: "admin" });

        await expectRejection(
          update(ADMIN_ID, MEMBER_ID, { username: "admin", name: "New", bio: "Bio", avatar: PNG }),
          ErrorCode.Conflict,
          "username_taken_in_organization"
        );
        expect(storedUser(MEMBER_ID)).toMatchObject({ username: "member", name: "Old Name", bio: null });
        expect(uploadAvatar).not.toHaveBeenCalled();
        expect(updateToUrl).not.toHaveBeenCalled();
        expect(disableByFrom).not.toHaveBeenCalled();
      });

      it("renames the member and repoints redirects to the new username", async () => {
        const result = await update(ADMIN_ID, MEMBER_ID, { username: "jane" });

        expect(result.username).toBe("jane");
        expect(storedUser(MEMBER_ID)?.username).toBe("jane");
        expect(getBaseUrl).toHaveBeenCalledWith({ organizationId: ORG_ID });
        expect(updateToUrl).toHaveBeenCalledWith({
          types: ["User"],
          toUrl: "https://acme.com/member",
          newToUrl: "https://acme.com/jane",
        });
        expect(disableByFrom).toHaveBeenCalledWith({ fromOrgId: ORG_ID, from: "jane", types: ["User"] });
      });

      it("leaves redirects alone when the username is unchanged", async () => {
        await update(ADMIN_ID, MEMBER_ID, { username: "member" });

        expect(updateToUrl).not.toHaveBeenCalled();
        expect(disableByFrom).not.toHaveBeenCalled();
      });
    });

    describe("avatar", () => {
      it("uploads a PNG avatar and stores its URL", async () => {
        const result = await update(ADMIN_ID, MEMBER_ID, { avatar: PNG });

        expect(uploadAvatar).toHaveBeenCalledWith({ userId: MEMBER_ID, avatar: PNG });
        expect(storedUser(MEMBER_ID)?.avatarUrl).toBe("https://cal.example.com/api/avatar/new.png");
        expect(result.avatarUrl).toBe("https://cal.example.com/api/avatar/new.png");
      });

      it("clears the avatar when given null", async () => {
        membershipRepository.seedUser({
          id: MEMBER_ID,
          username: "member",
          avatarUrl: "https://cal.example.com/api/avatar/old.png",
          organizationId: ORG_ID,
        });

        const result = await update(ADMIN_ID, MEMBER_ID, { avatar: null });

        expect(uploadAvatar).not.toHaveBeenCalled();
        expect(storedUser(MEMBER_ID)?.avatarUrl).toBeNull();
        expect(result.avatarUrl).toBeNull();
      });

      it.each([
        ["data:image/svg+xml;base64,PHN2Zz4="],
        ["https://evil.example.com/a.png"],
      ])("rejects %s", async (avatar) => {
        await expectRejection(
          update(ADMIN_ID, MEMBER_ID, { avatar, name: "New" }),
          ErrorCode.BadRequest,
          "organization_member_avatar_invalid"
        );
        expect(uploadAvatar).not.toHaveBeenCalled();
        expect(storedUser(MEMBER_ID)?.name).toBe("Old Name");
      });
    });

    it("saves the trimmed bio and returns the updated member", async () => {
      const result = await update(ADMIN_ID, MEMBER_ID, { bio: "  Hello  ", name: "Jane" });

      expect(result).toEqual({
        userId: MEMBER_ID,
        name: "Jane",
        email: "member@acme.com",
        username: "member",
        avatarUrl: null,
        bio: "Hello",
        role: "MEMBER",
        accepted: true,
      });
    });

    it("allows clearing the bio", async () => {
      membershipRepository.seedUser({
        id: MEMBER_ID,
        username: "member",
        bio: "Old",
        organizationId: ORG_ID,
      });

      await update(ADMIN_ID, MEMBER_ID, { bio: "   " });

      expect(storedUser(MEMBER_ID)?.bio).toBe("");
    });

    it("logs the changed fields without their values", async () => {
      await update(ADMIN_ID, MEMBER_ID, {
        name: "Secret Name",
        username: "jane",
        bio: "Secret bio",
        avatar: PNG,
      });

      expect(mockLogInfo).toHaveBeenCalledWith("organization.member.profile", {
        action: "organization.member.profile",
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        userId: MEMBER_ID,
        fields: ["username", "name", "bio", "avatarUrl"],
      });
      const logged = JSON.stringify(mockLogInfo.mock.calls);
      expect(logged).not.toContain("Secret");
      expect(logged).not.toContain("jane");
      expect(logged).not.toContain(PNG);
    });
  });

  describe("findMembershipCandidateByEmail", () => {
    it("trims and lowercases the email before the lookup", async () => {
      const findUserByEmail = vi.spyOn(membershipRepository, "findUserByEmail");
      membershipRepository.seedUser({
        id: 1,
        username: "alice",
        email: "alice@acme.com",
        organizationId: ORG_ID,
      });

      expect(await service.findMembershipCandidateByEmail("  Alice@ACME.com ")).toEqual({
        id: 1,
        username: "alice",
        email: "alice@acme.com",
        organizationId: ORG_ID,
      });
      expect(findUserByEmail).toHaveBeenCalledWith("alice@acme.com");
    });

    it("returns null for an unknown email", async () => {
      expect(await service.findMembershipCandidateByEmail("nobody@acme.com")).toBeNull();
    });
  });
});
