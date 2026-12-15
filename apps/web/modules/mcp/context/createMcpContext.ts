import { getUserRepository } from "@calcom/features/di/containers/UserRepository";
import type { AccessScope } from "@calcom/prisma/enums";
import { createContextInner } from "@calcom/trpc/server/createContext";
import { appRouter } from "@calcom/trpc/server/routers/_app";
import { createCallerFactory } from "@calcom/trpc/server/trpc";
import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";

const createAppCaller = createCallerFactory(appRouter);

export type McpCaller = ReturnType<typeof createAppCaller>;

export type McpUser = {
  id: number;
  uuid: string;
  username: string | null;
  name: string | null;
  email: string;
  timeZone: string;
  locale: string;
};

export type McpContext = {
  user: McpUser;
  scopes: ReadonlySet<AccessScope>;
  // The same tRPC procedures the web app calls, so every tool gets the app's own permission checks.
  caller: McpCaller;
};

// Headers that carry credentials of the MCP request itself must not reach procedures as if they were
// the web app's session cookie or an API key.
const STRIPPED_HEADERS = new Set(["authorization", "cookie"]);

function buildRequestForProcedures(headers: Headers): NextApiRequest {
  const forwarded: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (!STRIPPED_HEADERS.has(name.toLowerCase())) forwarded[name] = value;
  });
  return { headers: forwarded, cookies: {} } as NextApiRequest;
}

export async function createMcpContext(params: {
  userId: number;
  scopes: ReadonlySet<AccessScope>;
  headers: Headers;
}): Promise<McpContext | null> {
  const userFromDb = await getUserRepository().findUnlockedUserForSession({ userId: params.userId });
  if (!userFromDb?.email) return null;

  const user: McpUser = {
    id: userFromDb.id,
    uuid: userFromDb.uuid,
    username: userFromDb.username,
    name: userFromDb.name,
    email: userFromDb.email,
    timeZone: userFromDb.timeZone,
    locale: userFromDb.locale ?? "en",
  };

  // The OAuth token stands in for the session cookie; the procedures load the user from it themselves.
  const session: Session = {
    user: { id: user.id, uuid: user.uuid, email: user.email, name: user.name, username: user.username },
    upId: `usr-${user.id}`,
    hasValidLicense: true,
    expires: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  };

  const innerContext = await createContextInner({ session, locale: user.locale });
  const caller = createAppCaller({
    ...innerContext,
    req: buildRequestForProcedures(params.headers),
    res: {} as NextApiResponse,
  });

  return { user, scopes: params.scopes, caller };
}
