import { AccessScope } from "@calcom/prisma/enums";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMcpContext } from "../context/createMcpContext";

const findUnlockedUserForSession = vi.hoisted(() => vi.fn());

vi.mock("@calcom/features/di/containers/UserRepository", () => ({
  getUserRepository: () => ({ findUnlockedUserForSession }),
}));

describe("createMcpContext", () => {
  beforeEach(() => {
    findUnlockedUserForSession.mockReset();
  });

  it("acts for nobody when the user is locked or gone", async () => {
    findUnlockedUserForSession.mockResolvedValue(null);

    const context = await createMcpContext({ userId: 7, scopes: new Set(), headers: new Headers() });

    expect(context).toBeNull();
  });

  it("builds the user and a caller of the app's procedures", async () => {
    findUnlockedUserForSession.mockResolvedValue({
      id: 7,
      uuid: "user-uuid",
      username: "ada",
      name: "Ada",
      email: "ada@example.com",
      timeZone: "Europe/Warsaw",
      locale: null,
    });

    const context = await createMcpContext({
      userId: 7,
      scopes: new Set([AccessScope.READ_BOOKING]),
      headers: new Headers({ authorization: "Bearer secret", cookie: "session=1", host: "cal.example.com" }),
    });

    expect(findUnlockedUserForSession).toHaveBeenCalledWith({ userId: 7 });
    expect(context?.user).toEqual({
      id: 7,
      uuid: "user-uuid",
      username: "ada",
      name: "Ada",
      email: "ada@example.com",
      timeZone: "Europe/Warsaw",
      locale: "en",
    });
    expect(context?.scopes).toEqual(new Set(["READ_BOOKING"]));
    expect(context?.caller.viewer).toBeDefined();
  });
});
