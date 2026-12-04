import { ErrorWithCode } from "@calcom/lib/errors";
import { MembershipRole } from "@calcom/prisma/enums";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TeamInviteService } from "./TeamInviteService";
import { TeamMembersService } from "./TeamMembersService";

vi.mock("@calcom/features/organizations/di/OrganizationUrlService.container", () => ({
  getOrganizationUrlService: () => ({ getBaseUrlForTeam: async () => "https://app.example.com" }),
}));

// The real resolver lazily loads the Prisma-backed DI container; tests must never reach it.
vi.mock("@calcom/features/organizations/lib/defaultOrganization", () => ({
  requireDefaultOrganizationId: vi.fn(async () => 1),
}));

const { assignAllHostService } = vi.hoisted(() => ({
  assignAllHostService: { addMemberToTeams: vi.fn(), removeMemberFromTeams: vi.fn() },
}));

// The real getter builds a Prisma-backed DI container; tests must never reach it.
vi.mock("@calcom/features/host/di/AssignAllTeamMembersHostService.container", () => ({
  getAssignAllTeamMembersHostService: () => assignAllHostService,
}));

vi.mock("@calcom/lib/auth/hashPassword", () => ({
  hashPassword: vi.fn(async (password: string) => `hashed:${password}`),
}));

const makeMembershipRepo = (overrides: Record<string, unknown> = {}) => ({
  findUniqueByUserIdAndTeamId: vi.fn(),
  findTeamMembers: vi.fn(),
  countTeamMembers: vi.fn(),
  createTeamMembership: vi.fn(),
  acceptTeamMembership: vi.fn(),
  upsertAcceptedTeamMembership: vi.fn(),
  updateTeamMembershipRole: vi.fn(),
  deleteTeamMembership: vi.fn(),
  countAcceptedOwnersByTeamId: vi.fn(),
  ...overrides,
});

const makeTeamRepo = (overrides: Record<string, unknown> = {}) => ({
  findBasicById: vi.fn(),
  createTeamInviteToken: vi.fn(),
  findTeamInviteTokenByEmail: vi.fn(),
  findTeamInviteTokensByEmail: vi.fn(),
  deleteTeamInviteTokens: vi.fn(),
  findTeamInviteByToken: vi.fn(),
  ...overrides,
});

const makeUserRepo = (overrides: Record<string, unknown> = {}) => ({
  findInviteeByEmail: vi.fn(),
  createInvitedWithPendingTeamMembership: vi.fn(),
  switchToPasswordLogin: vi.fn(),
  setOrganizationId: vi.fn(),
  ...overrides,
});

const team = {
  id: 7,
  name: "BlueBee",
  slug: "bluebee",
  logoUrl: null,
  isOrganization: false,
  parentId: null as number | null,
};
const adminMembership = { id: 1, teamId: 7, userId: 9, role: MembershipRole.ADMIN, accepted: true };

describe("TeamMembersService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("listMembers", () => {
    it("returns paginated members for an accepted member", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(adminMembership),
        findTeamMembers: vi.fn().mockResolvedValue([]),
        countTeamMembers: vi.fn().mockResolvedValue(0),
      });
      const teamRepo = makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) });
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        makeUserRepo() as never,
        vi.fn()
      );

      const result = await service.listMembers({ teamId: 7, viewerId: 9, search: "ada", page: 1 });

      expect(result.total).toBe(0);
      expect(result.team).toEqual(team);
      expect(membershipRepo.findTeamMembers).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 7, search: "ada", skip: 0, take: 10 })
      );
    });

    it("forwards the accepted status filter to the repository", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(adminMembership),
        findTeamMembers: vi.fn().mockResolvedValue([]),
        countTeamMembers: vi.fn().mockResolvedValue(0),
      });
      const teamRepo = makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) });
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await service.listMembers({ teamId: 7, viewerId: 9, accepted: false, page: 1 });

      expect(membershipRepo.findTeamMembers).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 7, accepted: false, skip: 0, take: 10 })
      );
      expect(membershipRepo.countTeamMembers).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 7, accepted: false })
      );
    });

    it("rejects viewers without an accepted membership", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(null),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(service.listMembers({ teamId: 7, viewerId: 42 })).rejects.toBeInstanceOf(ErrorWithCode);
    });
  });

  describe("getTeam", () => {
    const buildService = (membership: unknown, teamResult: unknown) => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(membership),
      });
      const teamRepo = makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(teamResult) });
      return new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        makeUserRepo() as never,
        vi.fn()
      );
    };

    it("returns basic team info for an accepted member", async () => {
      const service = buildService(adminMembership, team);

      await expect(service.getTeam({ teamId: 7, viewerId: 9 })).resolves.toEqual(team);
    });

    it("rejects viewers without an accepted membership", async () => {
      const service = buildService(null, team);

      await expect(service.getTeam({ teamId: 7, viewerId: 42 })).rejects.toBeInstanceOf(ErrorWithCode);
    });

    it("rejects a non-member with Forbidden when the organizations flag is off", async () => {
      const service = buildService(null, team);

      await expect(service.getTeam({ teamId: 7, viewerId: 42 })).rejects.toMatchObject({
        code: "forbidden_error",
      });
    });

    it("hides the team from a non-member with NotFound when the organizations flag is on", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const service = buildService(null, team);

      await expect(service.getTeam({ teamId: 7, viewerId: 42 })).rejects.toMatchObject({
        code: "not_found_error",
      });
    });

    it("hides the team from a pending member with NotFound when the organizations flag is on", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const service = buildService({ ...adminMembership, accepted: false }, team);

      await expect(service.getTeam({ teamId: 7, viewerId: 9 })).rejects.toMatchObject({
        code: "not_found_error",
      });
    });

    it("keeps Forbidden for a non-admin member when the organizations flag is on", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValue({ ...adminMembership, role: MembershipRole.MEMBER }),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(
        service.inviteMember({
          teamId: 7,
          requesterId: 9,
          requesterName: "Member",
          email: "x@example.com",
          role: MembershipRole.MEMBER,
        })
      ).rejects.toMatchObject({ code: "forbidden_error" });
    });

    it("throws NotFound when the team does not exist", async () => {
      const service = buildService(adminMembership, null);

      await expect(service.getTeam({ teamId: 7, viewerId: 9 })).rejects.toBeInstanceOf(ErrorWithCode);
    });
  });

  describe("inviteMember", () => {
    it("creates a pending membership and emails an existing user", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce(adminMembership)
          .mockResolvedValueOnce(null),
        createTeamMembership: vi.fn().mockResolvedValue({ id: 3, role: "MEMBER", accepted: false }),
      });
      const teamRepo = makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) });
      const userRepo = makeUserRepo({
        findInviteeByEmail: vi
          .fn()
          .mockResolvedValue({ id: 11, email: "ada@example.com", name: "Ada", locale: "en" }),
      });
      const sendInviteEmail = vi.fn().mockResolvedValue(undefined);
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        sendInviteEmail
      );

      const result = await service.inviteMember({
        teamId: 7,
        requesterId: 9,
        requesterName: "Owner",
        email: "Ada@Example.com",
        role: MembershipRole.MEMBER,
      });

      expect(result).toEqual({ status: "invited", email: "ada@example.com" });
      expect(membershipRepo.createTeamMembership).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 7, userId: 11, accepted: false })
      );
      expect(sendInviteEmail).toHaveBeenCalledTimes(1);
    });

    it("creates an account with a pending membership for a brand-new email", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(adminMembership),
      });
      const teamRepo = makeTeamRepo({
        findBasicById: vi.fn().mockResolvedValue(team),
        findTeamInviteTokenByEmail: vi.fn().mockResolvedValue(null),
      });
      const userRepo = makeUserRepo({
        findInviteeByEmail: vi.fn().mockResolvedValue(null),
        createInvitedWithPendingTeamMembership: vi
          .fn()
          .mockResolvedValue({ id: 12, email: "new@example.com", locale: null }),
      });
      const sendInviteEmail = vi.fn().mockResolvedValue(undefined);
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        sendInviteEmail
      );

      const result = await service.inviteMember({
        teamId: 7,
        requesterId: 9,
        requesterName: "Owner",
        email: "New@example.com",
        role: MembershipRole.ADMIN,
      });

      expect(result).toEqual({ status: "invited-new", email: "new@example.com" });
      expect(userRepo.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith({
        email: "new@example.com",
        teamId: 7,
        role: MembershipRole.ADMIN,
        organizationId: 1,
      });
      expect(membershipRepo.createTeamMembership).not.toHaveBeenCalled();
      expect(teamRepo.createTeamInviteToken).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 7, email: "new@example.com" })
      );
      expect(sendInviteEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          isExistingUser: false,
          joinLink: expect.stringContaining("/auth/team-invite?token="),
        })
      );
    });

    it("rejects invites from non-admin members", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValue({ ...adminMembership, role: MembershipRole.MEMBER }),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(
        service.inviteMember({
          teamId: 7,
          requesterId: 9,
          requesterName: "Member",
          email: "x@example.com",
          role: MembershipRole.MEMBER,
        })
      ).rejects.toBeInstanceOf(ErrorWithCode);
    });

    it("rejects inviting someone who is already a member", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce(adminMembership)
          .mockResolvedValueOnce({ accepted: true, role: MembershipRole.MEMBER }),
      });
      const teamRepo = makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) });
      const userRepo = makeUserRepo({
        findInviteeByEmail: vi.fn().mockResolvedValue({ id: 11, email: "a@x.com", locale: "en" }),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        vi.fn()
      );

      await expect(
        service.inviteMember({
          teamId: 7,
          requesterId: 9,
          requesterName: "Owner",
          email: "a@x.com",
          role: MembershipRole.MEMBER,
        })
      ).rejects.toBeInstanceOf(ErrorWithCode);
    });
  });

  describe("inviteMember organization isolation", () => {
    const orgTeam = { ...team, parentId: 3 };

    const setup = ({
      teamResult = orgTeam,
      invitee,
      defaultOrganizationId = 1,
    }: {
      teamResult?: typeof team;
      invitee: { id: number; organizationId: number; username: string | null } | null;
      defaultOrganizationId?: number;
    }) => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce(adminMembership)
          .mockResolvedValueOnce(null),
        createTeamMembership: vi.fn().mockResolvedValue({ id: 3, role: "MEMBER", accepted: false }),
      });
      const teamRepo = makeTeamRepo({
        findBasicById: vi.fn().mockResolvedValue(teamResult),
        findTeamInviteTokenByEmail: vi.fn().mockResolvedValue(null),
      });
      const userRepo = makeUserRepo({
        findInviteeByEmail: vi
          .fn()
          .mockResolvedValue(
            invitee ? { ...invitee, email: "ada@example.com", locale: "en", hasPassword: true } : null
          ),
        createInvitedWithPendingTeamMembership: vi
          .fn()
          .mockResolvedValue({ id: 12, email: "ada@example.com", locale: null }),
      });
      const orgMembership = {
        addMember: vi.fn().mockResolvedValue(undefined),
        getRole: vi.fn().mockResolvedValue(null),
      };
      const sendInviteEmail = vi.fn().mockResolvedValue(undefined);
      const resolveDefaultOrganizationId = vi.fn().mockResolvedValue(defaultOrganizationId);
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        sendInviteEmail,
        () => orgMembership,
        resolveDefaultOrganizationId
      );
      const invite = () =>
        service.inviteMember({
          teamId: 7,
          requesterId: 9,
          requesterName: "Owner",
          email: "ada@example.com",
          role: MembershipRole.MEMBER,
        });
      return {
        invite,
        membershipRepo,
        userRepo,
        orgMembership,
        sendInviteEmail,
        resolveDefaultOrganizationId,
      };
    };

    it("ignores the parent organization when the flag is off", async () => {
      const { invite, userRepo, orgMembership } = setup({ invitee: null });

      await expect(invite()).resolves.toEqual({ status: "invited-new", email: "ada@example.com" });
      expect(userRepo.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: 1 })
      );
      expect(orgMembership.addMember).not.toHaveBeenCalled();
    });

    it("keeps the existing flow for a team without a parent organization", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { invite, membershipRepo, userRepo, orgMembership } = setup({
        teamResult: { ...team, parentId: null },
        invitee: { id: 11, organizationId: 4, username: "ada" },
      });

      await expect(invite()).resolves.toEqual({ status: "invited", email: "ada@example.com" });
      expect(membershipRepo.createTeamMembership).toHaveBeenCalledTimes(1);
      expect(orgMembership.addMember).not.toHaveBeenCalled();
      expect(userRepo.setOrganizationId).not.toHaveBeenCalled();
    });

    it("rejects an invitee from another organization", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { invite, membershipRepo, sendInviteEmail, orgMembership } = setup({
        invitee: { id: 11, organizationId: 4, username: "ada" },
      });

      const error = await invite().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ErrorWithCode);
      expect(error).toMatchObject({
        code: "conflict_error",
        message: "user_belongs_to_another_organization",
      });
      expect(membershipRepo.createTeamMembership).not.toHaveBeenCalled();
      expect(orgMembership.addMember).not.toHaveBeenCalled();
      expect(sendInviteEmail).not.toHaveBeenCalled();
    });

    it("invites a member of the same organization without re-adding them", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { invite, membershipRepo, orgMembership, userRepo } = setup({
        invitee: { id: 11, organizationId: 3, username: "ada" },
      });

      await expect(invite()).resolves.toEqual({ status: "invited", email: "ada@example.com" });
      expect(membershipRepo.createTeamMembership).toHaveBeenCalledTimes(1);
      expect(orgMembership.addMember).not.toHaveBeenCalled();
      expect(userRepo.setOrganizationId).not.toHaveBeenCalled();
    });

    it("creates a brand-new invitee inside the parent organization", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { invite, userRepo } = setup({ invitee: null });

      await expect(invite()).resolves.toEqual({ status: "invited-new", email: "ada@example.com" });
      expect(userRepo.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith({
        email: "ada@example.com",
        teamId: 7,
        role: MembershipRole.MEMBER,
        organizationId: 3,
      });
    });

    it("creates a brand-new invitee inside the parent organization without resolving the default", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { invite, userRepo, resolveDefaultOrganizationId } = setup({
        invitee: null,
        defaultOrganizationId: 1,
      });

      await invite();

      expect(userRepo.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: 3 })
      );
      expect(resolveDefaultOrganizationId).not.toHaveBeenCalled();
    });

    it("creates a brand-new invitee of a team without a parent organization in the default organization", async () => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { invite, userRepo, orgMembership } = setup({
        teamResult: { ...team, parentId: null },
        invitee: null,
        defaultOrganizationId: 1,
      });

      await expect(invite()).resolves.toEqual({ status: "invited-new", email: "ada@example.com" });
      expect(userRepo.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: 1 })
      );
      expect(orgMembership.addMember).not.toHaveBeenCalled();
    });

    it("creates a brand-new invitee in the default organization when the flag is off", async () => {
      const { invite, userRepo, orgMembership } = setup({ invitee: null, defaultOrganizationId: 1 });

      await invite();

      expect(userRepo.createInvitedWithPendingTeamMembership).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: 1 })
      );
      expect(orgMembership.addMember).not.toHaveBeenCalled();
    });

    it("creates no invitee when no default organization exists", async () => {
      const { invite, userRepo, resolveDefaultOrganizationId } = setup({ invitee: null });
      const failure = ErrorWithCode.Factory.PreconditionFailed("No default organization");
      resolveDefaultOrganizationId.mockRejectedValueOnce(failure);

      await expect(invite()).rejects.toBe(failure);
      expect(userRepo.createInvitedWithPendingTeamMembership).not.toHaveBeenCalled();
    });
  });

  describe("updateMemberRole", () => {
    it("protects the last owner from demotion", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce(adminMembership)
          .mockResolvedValueOnce({ id: 5, role: MembershipRole.OWNER, accepted: true }),
        countAcceptedOwnersByTeamId: vi.fn().mockResolvedValue(1),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(
        service.updateMemberRole({ teamId: 7, requesterId: 9, userId: 5, role: MembershipRole.MEMBER })
      ).rejects.toBeInstanceOf(ErrorWithCode);
      expect(membershipRepo.updateTeamMembershipRole).not.toHaveBeenCalled();
    });
  });

  describe("removeMember", () => {
    it("removes a regular member", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce(adminMembership)
          .mockResolvedValueOnce({ id: 6, role: MembershipRole.MEMBER, accepted: true }),
        deleteTeamMembership: vi.fn().mockResolvedValue({ id: 6 }),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      const result = await service.removeMember({ teamId: 7, requesterId: 9, userId: 12 });

      expect(result).toEqual({ id: 6 });
      expect(assignAllHostService.removeMemberFromTeams).toHaveBeenCalledWith({ userId: 12, teamIds: [7] });
    });

    it("protects the last owner from removal", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce({ ...adminMembership, role: MembershipRole.OWNER })
          .mockResolvedValueOnce({ id: 5, role: MembershipRole.OWNER, accepted: true }),
        countAcceptedOwnersByTeamId: vi.fn().mockResolvedValue(1),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(service.removeMember({ teamId: 7, requesterId: 9, userId: 5 })).rejects.toBeInstanceOf(
        ErrorWithCode
      );
      expect(assignAllHostService.removeMemberFromTeams).not.toHaveBeenCalled();
    });
  });

  describe("acceptPendingInvitesOnSignup", () => {
    const futureDate = () => new Date(Date.now() + 24 * 60 * 60 * 1000);
    const pastDate = () => new Date(Date.now() - 24 * 60 * 60 * 1000);

    const buildService = ({
      invites,
    }: {
      invites: {
        id: number;
        teamId: number | null;
        token: string;
        expires: Date;
        team: { id: number; parentId: number | null } | null;
      }[];
    }) => {
      const membershipRepo = makeMembershipRepo({
        upsertAcceptedTeamMembership: vi.fn().mockResolvedValue({ id: 9, accepted: true }),
      });
      const teamRepo = makeTeamRepo({
        findTeamInviteTokensByEmail: vi.fn().mockResolvedValue(invites),
        deleteTeamInviteTokens: vi.fn().mockResolvedValue({ count: 1 }),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        makeUserRepo() as never,
        vi.fn()
      );
      return { service, membershipRepo, teamRepo };
    };

    it("accepts a valid invite and consumes the token", async () => {
      const { service, membershipRepo, teamRepo } = buildService({
        invites: [{ id: 1, teamId: 7, token: "t1", expires: futureDate(), team: { id: 7, parentId: null } }],
      });

      const result = await service.acceptPendingInvitesOnSignup({
        userId: 12,
        email: "ada@example.com",
      });

      expect(result).toEqual({ status: "accepted", teamIds: [7] });
      expect(membershipRepo.upsertAcceptedTeamMembership).toHaveBeenCalledWith({
        teamId: 7,
        userId: 12,
      });
      expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledWith({
        teamId: 7,
        email: "ada@example.com",
      });
      expect(assignAllHostService.addMemberToTeams).toHaveBeenCalledTimes(1);
      expect(assignAllHostService.addMemberToTeams).toHaveBeenCalledWith({ userId: 12, teamIds: [7] });
    });

    it("adds the user as host on every accepted team in a single sync", async () => {
      const { service } = buildService({
        invites: [
          { id: 1, teamId: 7, token: "t1", expires: futureDate(), team: { id: 7, parentId: null } },
          { id: 2, teamId: 8, token: "t2", expires: futureDate(), team: { id: 8, parentId: null } },
          { id: 3, teamId: 9, token: "t3", expires: pastDate(), team: { id: 9, parentId: null } },
        ],
      });

      await service.acceptPendingInvitesOnSignup({ userId: 12, email: "ada@example.com" });

      expect(assignAllHostService.addMemberToTeams).toHaveBeenCalledTimes(1);
      expect(assignAllHostService.addMemberToTeams).toHaveBeenCalledWith({ userId: 12, teamIds: [7, 8] });
    });

    it("does not sync hosts when no invite was accepted", async () => {
      const { service } = buildService({
        invites: [{ id: 1, teamId: 7, token: "t1", expires: pastDate(), team: { id: 7, parentId: null } }],
      });

      await service.acceptPendingInvitesOnSignup({ userId: 12, email: "ada@example.com" });

      expect(assignAllHostService.addMemberToTeams).not.toHaveBeenCalled();
    });

    it("normalizes the email before lookup and cleanup", async () => {
      const { service, teamRepo } = buildService({
        invites: [{ id: 1, teamId: 7, token: "t1", expires: futureDate(), team: { id: 7, parentId: null } }],
      });

      await service.acceptPendingInvitesOnSignup({ userId: 12, email: "  Ada@Example.com " });

      expect(teamRepo.findTeamInviteTokensByEmail).toHaveBeenCalledWith({
        email: "ada@example.com",
      });
      expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledWith({
        teamId: 7,
        email: "ada@example.com",
      });
    });

    it("skips expired tokens without touching memberships", async () => {
      const { service, membershipRepo, teamRepo } = buildService({
        invites: [{ id: 1, teamId: 7, token: "t1", expires: pastDate(), team: { id: 7, parentId: null } }],
      });

      const result = await service.acceptPendingInvitesOnSignup({
        userId: 12,
        email: "ada@example.com",
      });

      expect(result).toEqual({ status: "no-invites", teamIds: [] });
      expect(membershipRepo.upsertAcceptedTeamMembership).not.toHaveBeenCalled();
      expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalled();
    });

    it("skips tokens whose team no longer exists", async () => {
      const { service, membershipRepo, teamRepo } = buildService({
        invites: [{ id: 1, teamId: null, token: "t1", expires: futureDate(), team: null }],
      });

      const result = await service.acceptPendingInvitesOnSignup({
        userId: 12,
        email: "ada@example.com",
      });

      expect(result).toEqual({ status: "no-invites", teamIds: [] });
      expect(membershipRepo.upsertAcceptedTeamMembership).not.toHaveBeenCalled();
      expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalled();
    });

    it("dedupes duplicate tokens for the same team (invite races)", async () => {
      const { service, membershipRepo, teamRepo } = buildService({
        invites: [
          { id: 1, teamId: 7, token: "t1", expires: futureDate(), team: { id: 7, parentId: null } },
          { id: 2, teamId: 7, token: "t2", expires: futureDate(), team: { id: 7, parentId: null } },
        ],
      });

      const result = await service.acceptPendingInvitesOnSignup({
        userId: 12,
        email: "ada@example.com",
      });

      expect(result).toEqual({ status: "accepted", teamIds: [7] });
      expect(membershipRepo.upsertAcceptedTeamMembership).toHaveBeenCalledTimes(2);
      expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledTimes(2);
    });

    it("accepts invites across multiple teams", async () => {
      const { service } = buildService({
        invites: [
          { id: 1, teamId: 7, token: "t1", expires: futureDate(), team: { id: 7, parentId: null } },
          { id: 2, teamId: 8, token: "t2", expires: futureDate(), team: { id: 8, parentId: null } },
        ],
      });

      const result = await service.acceptPendingInvitesOnSignup({
        userId: 12,
        email: "ada@example.com",
      });

      expect(result).toEqual({ status: "accepted", teamIds: [7, 8] });
    });

    it("accepts idempotently when the membership already exists", async () => {
      const { service, membershipRepo } = buildService({
        invites: [{ id: 1, teamId: 7, token: "t1", expires: futureDate(), team: { id: 7, parentId: null } }],
      });

      const result = await service.acceptPendingInvitesOnSignup({
        userId: 12,
        email: "ada@example.com",
      });

      expect(result.status).toBe("accepted");
      expect(membershipRepo.upsertAcceptedTeamMembership).toHaveBeenCalledWith({
        teamId: 7,
        userId: 12,
      });
    });

    it("returns no-invites for a blank email without querying", async () => {
      const { service, teamRepo } = buildService({ invites: [] });

      const result = await service.acceptPendingInvitesOnSignup({ userId: 12, email: "  " });

      expect(result).toEqual({ status: "no-invites", teamIds: [] });
      expect(teamRepo.findTeamInviteTokensByEmail).not.toHaveBeenCalled();
    });

    describe("organization scoping", () => {
      const orgInvites = () => [
        { id: 1, teamId: 21, token: "t1", expires: futureDate(), team: { id: 21, parentId: 20 } },
        { id: 2, teamId: 20, token: "t2", expires: futureDate(), team: { id: 20, parentId: null } },
        { id: 3, teamId: 31, token: "t3", expires: futureDate(), team: { id: 31, parentId: 30 } },
        { id: 4, teamId: 7, token: "t4", expires: futureDate(), team: { id: 7, parentId: null } },
      ];

      it("with the flag on, accepts only the organization and its sub-teams", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, membershipRepo, teamRepo } = buildService({ invites: orgInvites() });

        const result = await service.acceptPendingInvitesOnSignup({
          userId: 12,
          email: "ada@example.com",
          organizationId: 20,
        });

        expect(result).toEqual({ status: "accepted", teamIds: [21, 20] });
        expect(membershipRepo.upsertAcceptedTeamMembership).toHaveBeenCalledTimes(2);
        expect(membershipRepo.upsertAcceptedTeamMembership).not.toHaveBeenCalledWith({
          teamId: 31,
          userId: 12,
        });
        expect(membershipRepo.upsertAcceptedTeamMembership).not.toHaveBeenCalledWith({
          teamId: 7,
          userId: 12,
        });
        expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledTimes(2);
        expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalledWith({
          teamId: 31,
          email: "ada@example.com",
        });
        expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalledWith({
          teamId: 7,
          email: "ada@example.com",
        });
      });

      it("with the flag on, skips an invite whose team relation is missing", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, membershipRepo } = buildService({
          invites: [{ id: 1, teamId: 21, token: "t1", expires: futureDate(), team: null }],
        });

        const result = await service.acceptPendingInvitesOnSignup({
          userId: 12,
          email: "ada@example.com",
          organizationId: 20,
        });

        expect(result).toEqual({ status: "no-invites", teamIds: [] });
        expect(membershipRepo.upsertAcceptedTeamMembership).not.toHaveBeenCalled();
      });

      it("with the flag on but no organizationId, accepts every invite", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service } = buildService({ invites: orgInvites() });

        const result = await service.acceptPendingInvitesOnSignup({
          userId: 12,
          email: "ada@example.com",
          organizationId: null,
        });

        expect(result).toEqual({ status: "accepted", teamIds: [21, 20, 31, 7] });
      });

      it("with the flag off, ignores the organizationId and accepts every invite", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "0");
        const { service } = buildService({ invites: orgInvites() });

        const result = await service.acceptPendingInvitesOnSignup({
          userId: 12,
          email: "ada@example.com",
          organizationId: 20,
        });

        expect(result).toEqual({ status: "accepted", teamIds: [21, 20, 31, 7] });
      });
    });
  });

  describe("resendInvite", () => {
    const pendingInvitee = {
      id: 11,
      email: "ada@example.com",
      name: null,
      locale: "pl",
      identityProvider: "CAL",
      hasPassword: false,
    };

    const setup = (tokenRow: { id: number; token: string; expires: Date } | null) => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValueOnce(adminMembership)
          .mockResolvedValueOnce({ id: 5, role: MembershipRole.MEMBER, accepted: false }),
      });
      const teamRepo = makeTeamRepo({
        findBasicById: vi.fn().mockResolvedValue(team),
        findTeamInviteTokenByEmail: vi.fn().mockResolvedValue(tokenRow),
      });
      const userRepo = makeUserRepo({ findInviteeByEmail: vi.fn().mockResolvedValue(pendingInvitee) });
      const sendInviteEmail = vi.fn().mockResolvedValue(undefined);
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        sendInviteEmail
      );
      return { service, teamRepo, sendInviteEmail };
    };

    it("renews a still-valid token and forwards renewToken to the invite service", async () => {
      const { service, teamRepo, sendInviteEmail } = setup({
        id: 1,
        token: "pending-token",
        expires: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      const sendInviteSpy = vi.spyOn(TeamInviteService.prototype, "sendInvite");

      await service.resendInvite({
        teamId: 7,
        requesterId: 9,
        requesterName: "Owner",
        email: "ada@example.com",
      });

      expect(sendInviteSpy).toHaveBeenCalledWith(expect.objectContaining({ renewToken: true }));
      sendInviteSpy.mockRestore();
      expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledWith({ teamId: 7, email: "ada@example.com" });
      expect(teamRepo.createTeamInviteToken).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: 7,
          email: "ada@example.com",
          expires: expect.any(Date),
        })
      );
      const { expires } = teamRepo.createTeamInviteToken.mock.calls[0][0];
      expect(expires.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
      expect(sendInviteEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          locale: "pl",
          joinLink: expect.stringContaining("/auth/team-invite?token="),
        })
      );
      expect(sendInviteEmail.mock.calls[0][0].joinLink).not.toContain("pending-token");
    });

    it("rotates an expired token", async () => {
      const { service, teamRepo, sendInviteEmail } = setup({
        id: 1,
        token: "stale-token",
        expires: new Date(Date.now() - 24 * 60 * 60 * 1000),
      });

      await service.resendInvite({
        teamId: 7,
        requesterId: 9,
        requesterName: "Owner",
        email: "ada@example.com",
      });

      expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledWith({ teamId: 7, email: "ada@example.com" });
      expect(teamRepo.createTeamInviteToken).toHaveBeenCalledTimes(1);
      const joinLink: string = sendInviteEmail.mock.calls[0][0].joinLink;
      expect(joinLink).toContain("/auth/team-invite?token=");
      expect(joinLink).not.toContain("stale-token");
    });

    it("rejects resending when the email has no account", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo({
          findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(adminMembership),
        }) as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo({ findInviteeByEmail: vi.fn().mockResolvedValue(null) }) as never,
        vi.fn()
      );

      await expect(
        service.resendInvite({ teamId: 7, requesterId: 9, requesterName: "Owner", email: "x@example.com" })
      ).rejects.toBeInstanceOf(ErrorWithCode);
    });
  });

  describe("invite token page", () => {
    const validInvite = {
      identifier: "ada@example.com",
      teamId: 7,
      expires: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
    const invitee = {
      id: 11,
      email: "ada@example.com",
      name: null,
      locale: null,
      identityProvider: "CAL",
      hasPassword: false,
    };

    it("asks a passwordless invitee to set a password", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi.fn().mockResolvedValue(validInvite),
          findBasicById: vi.fn().mockResolvedValue(team),
        }) as never,
        makeUserRepo({ findInviteeByEmail: vi.fn().mockResolvedValue(invitee) }) as never,
        vi.fn()
      );

      await expect(service.getInviteByToken({ token: "t" })).resolves.toEqual({
        teamId: 7,
        teamName: "BlueBee",
        email: "ada@example.com",
        isOrganization: false,
        needsPassword: true,
        needsUsername: false,
      });
    });

    it("does not ask for a password when the account already has one", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi.fn().mockResolvedValue(validInvite),
          findBasicById: vi.fn().mockResolvedValue(team),
        }) as never,
        makeUserRepo({
          findInviteeByEmail: vi.fn().mockResolvedValue({ ...invitee, hasPassword: true }),
        }) as never,
        vi.fn()
      );

      const result = await service.getInviteByToken({ token: "t" });
      expect(result?.needsPassword).toBe(false);
    });

    it("asks a passwordless external-provider account to set a password", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi.fn().mockResolvedValue(validInvite),
          findBasicById: vi.fn().mockResolvedValue(team),
        }) as never,
        makeUserRepo({
          findInviteeByEmail: vi.fn().mockResolvedValue({ ...invitee, identityProvider: "GOOGLE" }),
        }) as never,
        vi.fn()
      );

      const result = await service.getInviteByToken({ token: "t" });
      expect(result?.needsPassword).toBe(true);
    });

    it("returns null for an expired token", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi
            .fn()
            .mockResolvedValue({ ...validInvite, expires: new Date(Date.now() - 1000) }),
        }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(service.getInviteByToken({ token: "t" })).resolves.toBeNull();
    });

    it("sets the password, accepts the membership and consumes the token", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValue({ id: 5, role: MembershipRole.MEMBER, accepted: false }),
      });
      const teamRepo = makeTeamRepo({
        findTeamInviteByToken: vi.fn().mockResolvedValue(validInvite),
        findBasicById: vi.fn().mockResolvedValue(team),
      });
      const userRepo = makeUserRepo({ findInviteeByEmail: vi.fn().mockResolvedValue(invitee) });
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        vi.fn()
      );

      const result = await service.completeInviteSignup({ token: "t", password: "Secret123" });

      expect(result).toEqual({ email: "ada@example.com", teamId: 7 });
      expect(userRepo.switchToPasswordLogin).toHaveBeenCalledWith({
        id: 11,
        hashedPassword: "hashed:Secret123",
      });
      expect(membershipRepo.acceptTeamMembership).toHaveBeenCalledWith({ teamId: 7, userId: 11 });
      expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledWith({ teamId: 7, email: "ada@example.com" });
      expect(assignAllHostService.addMemberToTeams).toHaveBeenCalledWith({ userId: 11, teamIds: [7] });
    });

    it("refuses to overwrite the password of an existing account", async () => {
      const userRepo = makeUserRepo({
        findInviteeByEmail: vi.fn().mockResolvedValue({ ...invitee, hasPassword: true }),
      });
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi.fn().mockResolvedValue(validInvite),
          findBasicById: vi.fn().mockResolvedValue(team),
        }) as never,
        userRepo as never,
        vi.fn()
      );

      await expect(
        service.completeInviteSignup({ token: "t", password: "Secret123" })
      ).rejects.toBeInstanceOf(ErrorWithCode);
      expect(userRepo.switchToPasswordLogin).not.toHaveBeenCalled();
    });

    it("rejects a weak password", async () => {
      const userRepo = makeUserRepo({ findInviteeByEmail: vi.fn().mockResolvedValue(invitee) });
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi.fn().mockResolvedValue(validInvite),
          findBasicById: vi.fn().mockResolvedValue(team),
        }) as never,
        userRepo as never,
        vi.fn()
      );

      await expect(service.completeInviteSignup({ token: "t", password: "short" })).rejects.toBeInstanceOf(
        ErrorWithCode
      );
      expect(userRepo.switchToPasswordLogin).not.toHaveBeenCalled();
    });
  });

  describe("acceptInvite", () => {
    it("accepts a pending invitation", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValue({ id: 6, role: MembershipRole.MEMBER, accepted: false }),
        acceptTeamMembership: vi.fn().mockResolvedValue({ id: 6, role: "MEMBER", accepted: true }),
      });
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo({ findBasicById: vi.fn().mockResolvedValue(team) }) as never,
        makeUserRepo() as never,
        vi.fn()
      );

      const result = await service.acceptInvite({ teamId: 7, userId: 12 });

      expect(result).toEqual({ status: "accepted" });
      expect(assignAllHostService.addMemberToTeams).toHaveBeenCalledWith({ userId: 12, teamIds: [7] });
    });

    it("does not sync hosts for an already accepted membership", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo({
          findUniqueByUserIdAndTeamId: vi
            .fn()
            .mockResolvedValue({ id: 6, role: MembershipRole.MEMBER, accepted: true }),
        }) as never,
        makeTeamRepo() as never,
        makeUserRepo() as never,
        vi.fn()
      );

      await expect(service.acceptInvite({ teamId: 7, userId: 12 })).resolves.toEqual({
        status: "already-accepted",
      });
      expect(assignAllHostService.addMemberToTeams).not.toHaveBeenCalled();
    });

    it("keeps the acceptance when the host sync fails", async () => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi
          .fn()
          .mockResolvedValue({ id: 6, role: MembershipRole.MEMBER, accepted: false }),
      });
      const failingHostService = {
        addMemberToTeams: vi.fn().mockRejectedValue(new Error("db down")),
        removeMemberFromTeams: vi.fn(),
      };
      const service = new TeamMembersService(
        membershipRepo as never,
        makeTeamRepo() as never,
        makeUserRepo() as never,
        vi.fn(),
        undefined,
        undefined,
        () => failingHostService
      );

      await expect(service.acceptInvite({ teamId: 7, userId: 12 })).resolves.toEqual({ status: "accepted" });
      expect(membershipRepo.acceptTeamMembership).toHaveBeenCalledWith({ teamId: 7, userId: 12 });
      expect(failingHostService.addMemberToTeams).toHaveBeenCalledWith({ userId: 12, teamIds: [7] });
    });
  });

  describe("organization admin access to organization teams", () => {
    const orgTeam = { ...team, parentId: 3 };
    const requesterId = 20;
    const targetUserId = 11;

    const setup = ({
      orgRole,
      roleOrganizationId = 3,
      teamResult = orgTeam,
    }: {
      orgRole: "OWNER" | "ADMIN" | "MEMBER" | null;
      roleOrganizationId?: number;
      teamResult?: typeof team;
    }) => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn(async ({ userId }: { userId: number }) =>
          userId === targetUserId ? { id: 5, role: MembershipRole.MEMBER, accepted: false } : null
        ),
        findTeamMembers: vi.fn().mockResolvedValue([]),
        countTeamMembers: vi.fn().mockResolvedValue(0),
        updateTeamMembershipRole: vi.fn().mockResolvedValue({ id: 5 }),
        deleteTeamMembership: vi.fn().mockResolvedValue({ id: 5 }),
      });
      const teamRepo = makeTeamRepo({
        findBasicById: vi.fn().mockResolvedValue(teamResult),
        findTeamInviteTokenByEmail: vi.fn().mockResolvedValue(null),
      });
      const userRepo = makeUserRepo({
        findInviteeByEmail: vi.fn().mockResolvedValue({
          id: targetUserId,
          email: "ada@example.com",
          locale: "en",
          hasPassword: true,
          organizationId: 3,
          username: "ada",
        }),
      });
      const orgMembership = {
        addMember: vi.fn(),
        getRole: vi.fn(async (_userId: number, organizationId: number) =>
          organizationId === roleOrganizationId ? orgRole : null
        ),
      };
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        vi.fn().mockResolvedValue(undefined),
        () => orgMembership
      );
      const calls = {
        getTeam: () => service.getTeam({ teamId: 7, viewerId: requesterId }),
        listMembers: () => service.listMembers({ teamId: 7, viewerId: requesterId }),
        inviteMember: () =>
          service.inviteMember({
            teamId: 7,
            requesterId,
            requesterName: "Org Admin",
            email: "ada@example.com",
            role: MembershipRole.MEMBER,
          }),
        updateMemberRole: () =>
          service.updateMemberRole({
            teamId: 7,
            requesterId,
            userId: targetUserId,
            role: MembershipRole.ADMIN,
          }),
        removeMember: () => service.removeMember({ teamId: 7, requesterId, userId: targetUserId }),
        resendInvite: () =>
          service.resendInvite({
            teamId: 7,
            requesterId,
            requesterName: "Org Admin",
            email: "ada@example.com",
          }),
      };
      return { calls, orgMembership, teamRepo };
    };

    const guardedMethods = [
      "getTeam",
      "listMembers",
      "inviteMember",
      "updateMemberRole",
      "removeMember",
      "resendInvite",
    ] as const;

    it.each(
      guardedMethods
    )("lets an admin of the parent organization call %s without team membership", async (method) => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { calls, orgMembership } = setup({ orgRole: "ADMIN" });

      await expect(calls[method]()).resolves.toBeDefined();
      expect(orgMembership.getRole).toHaveBeenCalledWith(requesterId, 3);
    });

    it.each(guardedMethods)("lets an owner of the parent organization call %s", async (method) => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { calls } = setup({ orgRole: "OWNER" });

      await expect(calls[method]()).resolves.toBeDefined();
    });

    it.each(guardedMethods)("hides the team from a plain organization member calling %s", async (method) => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { calls } = setup({ orgRole: "MEMBER" });

      await expect(calls[method]()).rejects.toMatchObject({ code: "not_found_error" });
    });

    it.each(
      guardedMethods
    )("hides the team from an admin of another organization calling %s", async (method) => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { calls } = setup({ orgRole: "ADMIN", roleOrganizationId: 4 });

      await expect(calls[method]()).rejects.toMatchObject({ code: "not_found_error" });
    });

    it.each(guardedMethods)("ignores organization roles for %s when the flag is off", async (method) => {
      const { calls, orgMembership } = setup({ orgRole: "ADMIN" });

      await expect(calls[method]()).rejects.toMatchObject({ code: "forbidden_error" });
      expect(orgMembership.getRole).not.toHaveBeenCalled();
    });

    it.each(guardedMethods)("returns NotFound from %s for an organization row", async (method) => {
      vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
      const { calls, orgMembership } = setup({
        orgRole: "ADMIN",
        teamResult: { ...team, isOrganization: true, parentId: null },
      });

      await expect(calls[method]()).rejects.toMatchObject({ code: "not_found_error" });
      expect(orgMembership.getRole).not.toHaveBeenCalled();
    });

    it.each(
      guardedMethods
    )("returns NotFound from %s for an organization row with the flag off", async (method) => {
      const { calls } = setup({
        orgRole: null,
        teamResult: { ...team, isOrganization: true, parentId: null },
      });

      await expect(calls[method]()).rejects.toMatchObject({ code: "not_found_error" });
    });
  });

  describe("getInviteByToken for organization invites", () => {
    it("reports that the invite targets an organization", async () => {
      const service = new TeamMembersService(
        makeMembershipRepo() as never,
        makeTeamRepo({
          findTeamInviteByToken: vi.fn().mockResolvedValue({
            identifier: "ada@example.com",
            teamId: 3,
            expires: new Date(Date.now() + 24 * 60 * 60 * 1000),
          }),
          findBasicById: vi.fn().mockResolvedValue({ ...team, id: 3, isOrganization: true }),
        }) as never,
        makeUserRepo({
          findInviteeByEmail: vi
            .fn()
            .mockResolvedValue({ id: 11, email: "ada@example.com", hasPassword: true }),
        }) as never,
        vi.fn()
      );

      await expect(service.getInviteByToken({ token: "t" })).resolves.toMatchObject({
        teamId: 3,
        isOrganization: true,
        needsPassword: false,
        needsUsername: false,
      });
    });
  });

  describe("organization invite username", () => {
    const orgRow = { ...team, id: 3, name: "Acme", isOrganization: true, parentId: null };
    const orgTeam = { ...team, parentId: 3 };
    const orgInvitee = {
      id: 11,
      email: "ada@example.com",
      name: null,
      locale: null,
      identityProvider: "CAL",
      organizationId: 3,
      username: null as string | null,
      hasPassword: true,
    };

    const setup = ({
      teamResult = orgTeam,
      invitee = orgInvitee,
      membership = { id: 5, role: MembershipRole.MEMBER, accepted: false } as {
        id: number;
        role: MembershipRole;
        accepted: boolean;
      } | null,
    }: {
      teamResult?: typeof team;
      invitee?: typeof orgInvitee;
      membership?: { id: number; role: MembershipRole; accepted: boolean } | null;
    } = {}) => {
      const membershipRepo = makeMembershipRepo({
        findUniqueByUserIdAndTeamId: vi.fn().mockResolvedValue(membership),
      });
      const teamRepo = makeTeamRepo({
        findTeamInviteByToken: vi.fn().mockResolvedValue({
          identifier: "ada@example.com",
          teamId: teamResult.id,
          expires: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }),
        findBasicById: vi.fn().mockResolvedValue(teamResult),
      });
      const userRepo = makeUserRepo({ findInviteeByEmail: vi.fn().mockResolvedValue(invitee) });
      const orgMembership = {
        addMember: vi.fn().mockResolvedValue(undefined),
        getRole: vi.fn().mockResolvedValue(null),
      };
      const service = new TeamMembersService(
        membershipRepo as never,
        teamRepo as never,
        userRepo as never,
        vi.fn(),
        () => orgMembership
      );
      return { service, membershipRepo, teamRepo, userRepo, orgMembership };
    };

    describe("getInviteByToken", () => {
      it("asks for a username on an organization invite", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service } = setup({ teamResult: orgRow });

        const result = await service.getInviteByToken({ token: "t" });
        expect(result?.needsUsername).toBe(true);
      });

      it("asks for a username on a team-in-organization invite", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service } = setup();

        const result = await service.getInviteByToken({ token: "t" });
        expect(result?.needsUsername).toBe(true);
      });

      it("does not ask for a username when the flag is off", async () => {
        const { service } = setup({ teamResult: orgRow });

        const result = await service.getInviteByToken({ token: "t" });
        expect(result?.needsUsername).toBe(false);
      });

      it("does not ask for a username for a team without a parent organization", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service } = setup({ teamResult: team });

        const result = await service.getInviteByToken({ token: "t" });
        expect(result?.needsUsername).toBe(false);
      });

      it("does not ask for a username when the invitee already has one", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service } = setup({ invitee: { ...orgInvitee, username: "ada" } });

        const result = await service.getInviteByToken({ token: "t" });
        expect(result?.needsUsername).toBe(false);
      });

      it("does not expose the organization id", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service } = setup();

        const result = await service.getInviteByToken({ token: "t" });
        expect(result).not.toHaveProperty("organizationId");
      });
    });

    describe("completeInviteSignup", () => {
      it("joins an organization with only a username when the invitee has a password", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, membershipRepo, teamRepo, userRepo, orgMembership } = setup({ teamResult: orgRow });

        const result = await service.completeInviteSignup({ token: "t", username: "Ada Lovelace" });

        expect(result).toEqual({ email: "ada@example.com", teamId: 3 });
        expect(orgMembership.addMember).toHaveBeenCalledWith({
          organizationId: 3,
          userId: 11,
          role: "MEMBER",
          username: "ada-lovelace",
        });
        expect(userRepo.switchToPasswordLogin).not.toHaveBeenCalled();
        expect(membershipRepo.acceptTeamMembership).toHaveBeenCalledWith({ teamId: 3, userId: 11 });
        expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledWith({ teamId: 3, email: "ada@example.com" });
      });

      it("adds a team invitee to the parent organization", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, membershipRepo, orgMembership } = setup();

        await service.completeInviteSignup({ token: "t", username: "ada" });

        expect(orgMembership.addMember).toHaveBeenCalledWith(
          expect.objectContaining({ organizationId: 3, userId: 11, username: "ada" })
        );
        expect(membershipRepo.acceptTeamMembership).toHaveBeenCalledWith({ teamId: 7, userId: 11 });
      });

      it("skips accepting a team membership that is already accepted", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, membershipRepo, teamRepo } = setup({
          membership: { id: 5, role: MembershipRole.MEMBER, accepted: true },
        });

        await service.completeInviteSignup({ token: "t", username: "ada" });

        expect(membershipRepo.acceptTeamMembership).not.toHaveBeenCalled();
        expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledTimes(1);
      });

      it("sets the password and joins the organization", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, userRepo, orgMembership } = setup({
          invitee: { ...orgInvitee, hasPassword: false },
        });

        await service.completeInviteSignup({ token: "t", password: "Secret123", username: "ada" });

        expect(orgMembership.addMember).toHaveBeenCalledTimes(1);
        expect(userRepo.switchToPasswordLogin).toHaveBeenCalledWith({
          id: 11,
          hashedPassword: "hashed:Secret123",
        });
      });

      it.each([undefined, "", "!!!"])("rejects a missing or unusable username (%s)", async (username) => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, orgMembership, teamRepo } = setup();

        await expect(service.completeInviteSignup({ token: "t", username })).rejects.toMatchObject({
          code: "bad_request_error",
          message: "A username is required to join this organization",
        });
        expect(orgMembership.addMember).not.toHaveBeenCalled();
        expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalled();
      });

      it("rejects a missing password when one is needed", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, orgMembership } = setup({ invitee: { ...orgInvitee, hasPassword: false } });

        await expect(service.completeInviteSignup({ token: "t", username: "ada" })).rejects.toMatchObject({
          code: "bad_request_error",
          message: "Password does not meet the requirements",
        });
        expect(orgMembership.addMember).not.toHaveBeenCalled();
      });

      it("rejects when neither a password nor a username is needed", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, orgMembership } = setup({ invitee: { ...orgInvitee, username: "ada" } });

        await expect(service.completeInviteSignup({ token: "t", username: "ada" })).rejects.toMatchObject({
          code: "bad_request_error",
        });
        expect(orgMembership.addMember).not.toHaveBeenCalled();
      });

      it("maps a taken username to a Conflict without setting the password or consuming the token", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, userRepo, teamRepo, orgMembership } = setup({
          invitee: { ...orgInvitee, hasPassword: false },
        });
        orgMembership.addMember.mockRejectedValueOnce(
          ErrorWithCode.Factory.Conflict("username_taken_in_organization")
        );

        await expect(
          service.completeInviteSignup({ token: "t", password: "Secret123", username: "ada" })
        ).rejects.toMatchObject({ code: "conflict_error", message: "username_taken_in_organization" });
        expect(userRepo.switchToPasswordLogin).not.toHaveBeenCalled();
        expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalled();
      });

      it("propagates other organization membership failures", async () => {
        vi.stubEnv("ORGANIZATIONS_ENABLED", "1");
        const { service, teamRepo, orgMembership } = setup();
        const failure = ErrorWithCode.Factory.Conflict("user_belongs_to_another_organization");
        orgMembership.addMember.mockRejectedValueOnce(failure);

        await expect(service.completeInviteSignup({ token: "t", username: "ada" })).rejects.toBe(failure);
        expect(teamRepo.deleteTeamInviteTokens).not.toHaveBeenCalled();
      });

      it("keeps the password-only flow and never joins the organization when the flag is off", async () => {
        const { service, userRepo, orgMembership, teamRepo } = setup({
          invitee: { ...orgInvitee, hasPassword: false },
        });

        await service.completeInviteSignup({ token: "t", password: "Secret123", username: "ada" });

        expect(orgMembership.addMember).not.toHaveBeenCalled();
        expect(userRepo.switchToPasswordLogin).toHaveBeenCalledTimes(1);
        expect(teamRepo.deleteTeamInviteTokens).toHaveBeenCalledTimes(1);
      });
    });
  });
});
