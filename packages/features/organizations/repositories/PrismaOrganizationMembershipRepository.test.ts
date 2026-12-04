import { ErrorCode } from "@calcom/lib/errorCodes";
import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { describe, expect, it, vi } from "vitest";
import { PrismaOrganizationMembershipRepository } from "./PrismaOrganizationMembershipRepository";

function uniqueConstraintError() {
  return new Prisma.PrismaClientKnownRequestError("x", { code: "P2002", clientVersion: "6" });
}

function buildRepository() {
  const user = { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() };
  const profile = { findFirst: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() };
  const membership = {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    upsert: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
  };
  const team = { findMany: vi.fn() };
  const client = { user, profile, membership, team };
  const $transaction = vi.fn((arg: Promise<unknown>[] | ((tx: typeof client) => Promise<unknown>)) =>
    typeof arg === "function" ? arg(client) : Promise.all(arg)
  );
  const prismaClient = { ...client, $transaction } as unknown as PrismaClient;
  return {
    repository: new PrismaOrganizationMembershipRepository(prismaClient),
    user,
    profile,
    membership,
    team,
    $transaction,
  };
}

describe("PrismaOrganizationMembershipRepository", () => {
  it("findUserById selects only the fields it needs", async () => {
    const { repository, user } = buildRepository();
    const row = { id: 7, username: "alice", email: "alice@acme.com", organizationId: null };
    user.findUnique.mockResolvedValue(row);

    const result = await repository.findUserById(7);

    expect(user.findUnique).toHaveBeenCalledWith({
      where: { id: 7 },
      select: { id: true, username: true, email: true, organizationId: true },
    });
    expect(user.findUnique.mock.calls[0][0]).not.toHaveProperty("include");
    expect(result).toEqual(row);
  });

  describe("findUserByEmail", () => {
    it("matches the email case-insensitively and selects only the fields it needs", async () => {
      const { repository, user } = buildRepository();
      const row = { id: 7, username: "alice", email: "alice@acme.com", organizationId: 2 };
      user.findFirst.mockResolvedValue(row);

      const result = await repository.findUserByEmail("Alice@Acme.com");

      expect(user.findFirst).toHaveBeenCalledWith({
        where: { email: { equals: "Alice@Acme.com", mode: "insensitive" } },
        select: { id: true, username: true, email: true, organizationId: true },
      });
      expect(user.findFirst.mock.calls[0][0]).not.toHaveProperty("include");
      expect(result).toEqual(row);
    });

    it("returns null when no user has the email", async () => {
      const { repository, user } = buildRepository();
      user.findFirst.mockResolvedValue(null);

      expect(await repository.findUserByEmail("nobody@acme.com")).toBeNull();
    });
  });

  describe("isUsernameTaken", () => {
    it("checks users and profiles in the organization, excluding the user", async () => {
      const { repository, user, profile } = buildRepository();
      user.findFirst.mockResolvedValue(null);
      profile.findFirst.mockResolvedValue(null);

      const result = await repository.isUsernameTaken({
        organizationId: 1,
        username: "alice",
        excludeUserId: 7,
      });

      expect(result).toBe(false);
      expect(user.findFirst).toHaveBeenCalledWith({
        where: { username: "alice", organizationId: 1, id: { not: 7 } },
        select: { id: true },
      });
      expect(profile.findFirst).toHaveBeenCalledWith({
        where: { username: "alice", organizationId: 1, userId: { not: 7 } },
        select: { id: true },
      });
    });

    it("returns true when a user holds the username", async () => {
      const { repository, user, profile } = buildRepository();
      user.findFirst.mockResolvedValue({ id: 8 });
      profile.findFirst.mockResolvedValue(null);

      expect(
        await repository.isUsernameTaken({ organizationId: 1, username: "alice", excludeUserId: 7 })
      ).toBe(true);
    });

    it("returns true when a profile holds the username", async () => {
      const { repository, user, profile } = buildRepository();
      user.findFirst.mockResolvedValue(null);
      profile.findFirst.mockResolvedValue({ id: 3 });

      expect(
        await repository.isUsernameTaken({ organizationId: 1, username: "alice", excludeUserId: 7 })
      ).toBe(true);
    });
  });

  describe("addMember", () => {
    it("links the user, upserts the profile and membership in one transaction", async () => {
      const { repository, user, profile, membership, $transaction } = buildRepository();
      user.update.mockResolvedValue({ id: 7 });
      profile.upsert.mockResolvedValue({ id: 3 });
      membership.upsert.mockResolvedValue({ role: "OWNER" });

      const result = await repository.addMember({
        organizationId: 1,
        userId: 7,
        username: "alice",
        role: "MEMBER",
      });

      expect($transaction).toHaveBeenCalledTimes(1);
      expect($transaction.mock.calls[0][0]).toHaveLength(3);

      expect(user.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { organizationId: 1, username: "alice" },
        select: { id: true },
      });

      const profileArgs = profile.upsert.mock.calls[0][0];
      expect(profileArgs.where).toEqual({ userId_organizationId: { userId: 7, organizationId: 1 } });
      expect(profileArgs.create).toEqual({
        uid: expect.any(String),
        userId: 7,
        organizationId: 1,
        username: "alice",
      });
      expect(profileArgs.create.uid.length).toBeGreaterThan(0);
      expect(profileArgs.update).toEqual({ username: "alice" });
      expect(profileArgs.select).toEqual({ id: true });

      const membershipArgs = membership.upsert.mock.calls[0][0];
      expect(membershipArgs.where).toEqual({ userId_teamId: { userId: 7, teamId: 1 } });
      expect(membershipArgs.create).toEqual({ userId: 7, teamId: 1, role: "MEMBER", accepted: true });
      expect(membershipArgs.update).toEqual({ accepted: true });
      expect(membershipArgs.update).not.toHaveProperty("role");
      expect(membershipArgs.select).toEqual({ role: true });

      for (const args of [user.update, profile.upsert, membership.upsert].map((fn) => fn.mock.calls[0][0])) {
        expect(args).not.toHaveProperty("include");
      }

      expect(result).toEqual({ userId: 7, organizationId: 1, role: "OWNER" });
    });
  });

  describe("findRole", () => {
    it("returns the role of an accepted membership", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue({ role: "ADMIN", accepted: true });

      const result = await repository.findRole({ organizationId: 1, userId: 7 });

      expect(membership.findUnique).toHaveBeenCalledWith({
        where: { userId_teamId: { userId: 7, teamId: 1 } },
        select: { role: true, accepted: true },
      });
      expect(result).toBe("ADMIN");
    });

    it("returns null for a non-accepted membership", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue({ role: "OWNER", accepted: false });

      expect(await repository.findRole({ organizationId: 1, userId: 7 })).toBeNull();
    });

    it("returns null when there is no membership", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue(null);

      expect(await repository.findRole({ organizationId: 1, userId: 7 })).toBeNull();
    });
  });

  describe("findMembership", () => {
    it("returns pending memberships too", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue({ role: "OWNER", accepted: false });

      const result = await repository.findMembership({ organizationId: 1, userId: 7 });

      expect(membership.findUnique).toHaveBeenCalledWith({
        where: { userId_teamId: { userId: 7, teamId: 1 } },
        select: { role: true, accepted: true },
      });
      expect(result).toEqual({ role: "OWNER", accepted: false });
    });

    it("returns null when there is no membership", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue(null);

      expect(await repository.findMembership({ organizationId: 1, userId: 7 })).toBeNull();
    });
  });

  it("createPendingMembership creates a non-accepted membership", async () => {
    const { repository, membership } = buildRepository();

    await repository.createPendingMembership({ organizationId: 1, userId: 7, role: "ADMIN" });

    expect(membership.create).toHaveBeenCalledWith({
      data: { userId: 7, teamId: 1, role: "ADMIN", accepted: false },
      select: { id: true },
    });
  });

  it("countOwners counts accepted owners of the organization", async () => {
    const { repository, membership } = buildRepository();
    membership.count.mockResolvedValue(2);

    const result = await repository.countOwners(1);

    expect(membership.count).toHaveBeenCalledWith({ where: { teamId: 1, role: "OWNER", accepted: true } });
    expect(result).toBe(2);
  });

  it("countPendingOwners counts owner invites not accepted yet", async () => {
    const { repository, membership } = buildRepository();
    membership.count.mockResolvedValue(1);

    const result = await repository.countPendingOwners(1);

    expect(membership.count).toHaveBeenCalledWith({ where: { teamId: 1, role: "OWNER", accepted: false } });
    expect(result).toBe(1);
  });

  it("findPendingOwners lists not accepted owners in invite order", async () => {
    const { repository, membership } = buildRepository();
    membership.findMany.mockResolvedValue([
      { user: { id: 7, name: "Ann", email: "ann@example.com" } },
      { user: { id: 9, name: null, email: "bob@example.com" } },
    ]);

    const result = await repository.findPendingOwners(1);

    expect(membership.findMany).toHaveBeenCalledWith({
      where: { teamId: 1, role: "OWNER", accepted: false },
      orderBy: { id: "asc" },
      select: { user: { select: { id: true, name: true, email: true } } },
    });
    expect(membership.findMany.mock.calls[0][0]).not.toHaveProperty("include");
    expect(result).toEqual([
      { userId: 7, name: "Ann", email: "ann@example.com" },
      { userId: 9, name: null, email: "bob@example.com" },
    ]);
  });

  it("updateRole updates the membership role", async () => {
    const { repository, membership } = buildRepository();
    membership.update.mockResolvedValue({ userId: 7, role: "ADMIN" });

    const result = await repository.updateRole({ organizationId: 1, userId: 7, role: "ADMIN" });

    expect(membership.update).toHaveBeenCalledWith({
      where: { userId_teamId: { userId: 7, teamId: 1 } },
      data: { role: "ADMIN" },
      select: { userId: true, role: true },
    });
    expect(membership.update.mock.calls[0][0]).not.toHaveProperty("include");
    expect(result).toEqual({ userId: 7, role: "ADMIN" });
  });

  describe("listMembers", () => {
    const memberSelect = {
      id: true,
      role: true,
      accepted: true,
      user: { select: { id: true, name: true, email: true, username: true, avatarUrl: true, bio: true } },
    };

    function memberRow(id: number, overrides: { role?: string; accepted?: boolean } = {}) {
      return {
        id,
        role: overrides.role ?? "MEMBER",
        accepted: overrides.accepted ?? true,
        user: {
          id: id + 100,
          name: `User ${id}`,
          email: `user${id}@acme.com`,
          username: `user${id}`,
          avatarUrl: id === 1 ? "https://acme.com/a.png" : null,
          bio: id === 1 ? "Hello" : null,
        },
      };
    }

    it("lists the organization's memberships by id and selects only the fields it needs", async () => {
      const { repository, membership } = buildRepository();
      membership.findMany.mockResolvedValue([]);

      await repository.listMembers({ organizationId: 1, limit: 10 });

      expect(membership.findMany).toHaveBeenCalledWith({
        where: { teamId: 1 },
        orderBy: { id: "asc" },
        take: 11,
        select: memberSelect,
      });
      expect(membership.findMany.mock.calls[0][0]).not.toHaveProperty("include");
    });

    it("filters by search across name, email and username and starts after the cursor", async () => {
      const { repository, membership } = buildRepository();
      membership.findMany.mockResolvedValue([]);

      await repository.listMembers({ organizationId: 1, search: "ali", cursor: 40, limit: 5 });

      expect(membership.findMany).toHaveBeenCalledWith({
        where: {
          teamId: 1,
          id: { gt: 40 },
          user: {
            OR: [
              { name: { contains: "ali", mode: "insensitive" } },
              { email: { contains: "ali", mode: "insensitive" } },
              { username: { contains: "ali", mode: "insensitive" } },
            ],
          },
        },
        orderBy: { id: "asc" },
        take: 6,
        select: memberSelect,
      });
    });

    it("maps rows to member records and omits nextCursor when there are no more rows", async () => {
      const { repository, membership } = buildRepository();
      membership.findMany.mockResolvedValue([
        memberRow(1, { role: "OWNER" }),
        memberRow(2, { role: "ADMIN", accepted: false }),
      ]);

      const result = await repository.listMembers({ organizationId: 1, limit: 2 });

      expect(result).toEqual({
        items: [
          {
            membershipId: 1,
            userId: 101,
            name: "User 1",
            email: "user1@acme.com",
            username: "user1",
            avatarUrl: "https://acme.com/a.png",
            bio: "Hello",
            role: "OWNER",
            accepted: true,
          },
          {
            membershipId: 2,
            userId: 102,
            name: "User 2",
            email: "user2@acme.com",
            username: "user2",
            avatarUrl: null,
            bio: null,
            role: "ADMIN",
            accepted: false,
          },
        ],
      });
      expect(result).not.toHaveProperty("nextCursor");
    });

    it("returns limit items and the last membership id as nextCursor when more rows exist", async () => {
      const { repository, membership } = buildRepository();
      membership.findMany.mockResolvedValue([memberRow(3), memberRow(5), memberRow(8)]);

      const result = await repository.listMembers({ organizationId: 1, limit: 2 });

      expect(result.items.map((item) => item.membershipId)).toEqual([3, 5]);
      expect(result.nextCursor).toBe(5);
    });
  });

  describe("findMember", () => {
    it("selects the member fields by the user/team key and maps the row", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue({
        id: 4,
        role: "ADMIN",
        accepted: true,
        user: {
          id: 7,
          name: "Alice",
          email: "alice@acme.com",
          username: "alice",
          avatarUrl: "https://acme.com/a.png",
          bio: "Hi",
        },
      });

      const result = await repository.findMember({ organizationId: 1, userId: 7 });

      expect(membership.findUnique).toHaveBeenCalledWith({
        where: { userId_teamId: { userId: 7, teamId: 1 } },
        select: {
          id: true,
          role: true,
          accepted: true,
          user: {
            select: { id: true, name: true, email: true, username: true, avatarUrl: true, bio: true },
          },
        },
      });
      expect(result).toEqual({
        membershipId: 4,
        userId: 7,
        name: "Alice",
        email: "alice@acme.com",
        username: "alice",
        avatarUrl: "https://acme.com/a.png",
        bio: "Hi",
        role: "ADMIN",
        accepted: true,
      });
    });

    it("returns null when the user is not a member", async () => {
      const { repository, membership } = buildRepository();
      membership.findUnique.mockResolvedValue(null);

      expect(await repository.findMember({ organizationId: 1, userId: 7 })).toBeNull();
    });
  });

  describe("updateUserProfile", () => {
    it("updates only the given profile fields and selects just the id", async () => {
      const { repository, user } = buildRepository();
      user.update.mockResolvedValue({ id: 7 });

      await repository.updateUserProfile({ userId: 7, data: { bio: "New", avatarUrl: null } });

      expect(user.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { bio: "New", avatarUrl: null },
        select: { id: true },
      });
    });
  });

  describe("listTeams", () => {
    const teamSelect = {
      id: true,
      name: true,
      slug: true,
      _count: { select: { members: { where: { accepted: true } } } },
      members: { where: { userId: 9, accepted: true }, select: { id: true }, take: 1 },
    };

    it("lists only the organization's sub-teams and counts accepted members", async () => {
      const { repository, team } = buildRepository();
      team.findMany.mockResolvedValue([]);

      await repository.listTeams({ organizationId: 1, viewerUserId: 9, limit: 10 });

      expect(team.findMany).toHaveBeenCalledWith({
        where: { parentId: 1, isOrganization: false },
        orderBy: { id: "asc" },
        take: 11,
        select: teamSelect,
      });
      expect(team.findMany.mock.calls[0][0]).not.toHaveProperty("include");
    });

    it("filters by member, cursor and name/slug search", async () => {
      const { repository, team } = buildRepository();
      team.findMany.mockResolvedValue([]);

      await repository.listTeams({
        organizationId: 1,
        viewerUserId: 9,
        memberUserId: 9,
        search: "eng",
        cursor: 4,
        limit: 5,
      });

      expect(team.findMany.mock.calls[0][0].where).toEqual({
        parentId: 1,
        isOrganization: false,
        members: { some: { userId: 9, accepted: true } },
        id: { gt: 4 },
        OR: [
          { name: { contains: "eng", mode: "insensitive" } },
          { slug: { contains: "eng", mode: "insensitive" } },
        ],
      });
    });

    it("maps rows to team records and returns the last team id as nextCursor", async () => {
      const { repository, team } = buildRepository();
      const row = (id: number, viewerRows: { id: number }[]) => ({
        id,
        name: `Team ${id}`,
        slug: null,
        _count: { members: id },
        members: viewerRows,
      });
      team.findMany.mockResolvedValue([row(2, [{ id: 50 }]), row(3, []), row(7, [])]);

      const result = await repository.listTeams({ organizationId: 1, viewerUserId: 9, limit: 2 });

      expect(result).toEqual({
        items: [
          { teamId: 2, name: "Team 2", slug: null, memberCount: 2, viewerIsMember: true },
          { teamId: 3, name: "Team 3", slug: null, memberCount: 3, viewerIsMember: false },
        ],
        nextCursor: 3,
      });
    });
  });

  describe("updateUsername", () => {
    it("updates the user and the existing organization profile in one transaction", async () => {
      const { repository, user, profile, $transaction } = buildRepository();
      user.update.mockResolvedValue({ id: 7 });
      profile.updateMany.mockResolvedValue({ count: 1 });

      await repository.updateUsername({ userId: 7, organizationId: 1, username: "alice" });

      expect($transaction).toHaveBeenCalledTimes(1);
      expect($transaction.mock.calls[0][0]).toHaveLength(2);
      expect(user.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { username: "alice" },
        select: { id: true },
      });
      expect(profile.updateMany).toHaveBeenCalledWith({
        where: { userId: 7, organizationId: 1 },
        data: { username: "alice" },
      });
      expect(profile.upsert).not.toHaveBeenCalled();
    });

    it("maps a unique-constraint violation to a Conflict error", async () => {
      const { repository, user, profile } = buildRepository();
      user.update.mockResolvedValue({ id: 7 });
      profile.updateMany.mockRejectedValue(uniqueConstraintError());

      await expect(
        repository.updateUsername({ userId: 7, organizationId: 1, username: "alice" })
      ).rejects.toMatchObject({
        code: ErrorCode.Conflict,
        message: "username_taken_in_organization",
      });
    });

    it("rethrows other errors unchanged", async () => {
      const { repository, user } = buildRepository();
      const error = new Error("connection lost");
      user.update.mockRejectedValue(error);

      await expect(
        repository.updateUsername({ userId: 7, organizationId: null, username: "alice" })
      ).rejects.toBe(error);
    });
  });

  describe("updateUsernameAndUpsertProfile", () => {
    it("updates the user and upserts the organization profile in one transaction", async () => {
      const { repository, user, profile, $transaction } = buildRepository();
      user.update.mockResolvedValue({ id: 7 });
      profile.upsert.mockResolvedValue({ id: 3 });

      await repository.updateUsernameAndUpsertProfile({ userId: 7, organizationId: 1, username: "alice" });

      expect($transaction).toHaveBeenCalledTimes(1);
      expect($transaction.mock.calls[0][0]).toHaveLength(2);
      expect(user.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { username: "alice" },
        select: { id: true },
      });
      expect(profile.upsert).toHaveBeenCalledWith({
        where: { userId_organizationId: { userId: 7, organizationId: 1 } },
        create: { uid: expect.any(String), userId: 7, organizationId: 1, username: "alice" },
        update: { username: "alice" },
        select: { id: true },
      });
      expect(profile.upsert.mock.calls[0][0].create.uid).not.toBe("");
    });

    it("maps a unique-constraint violation to a Conflict error", async () => {
      const { repository, user } = buildRepository();
      user.update.mockRejectedValue(uniqueConstraintError());

      await expect(
        repository.updateUsernameAndUpsertProfile({ userId: 7, organizationId: 1, username: "alice" })
      ).rejects.toMatchObject({
        code: ErrorCode.Conflict,
        message: "username_taken_in_organization",
      });
    });

    it("rethrows other errors unchanged", async () => {
      const { repository, profile } = buildRepository();
      const error = new Error("connection lost");
      profile.upsert.mockRejectedValue(error);

      await expect(
        repository.updateUsernameAndUpsertProfile({ userId: 7, organizationId: 1, username: "alice" })
      ).rejects.toBe(error);
    });
  });
});
