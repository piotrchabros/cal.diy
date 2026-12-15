import { getOAuthService } from "@calcom/features/oauth/di/OAuthService.container";
import { getMcpResourceUrl } from "@calcom/features/oauth/lib/mcpResource";
import { getProtectedResourceMetadataUrl } from "@calcom/features/oauth/lib/oauthMetadata";
import type { AccessScope } from "@calcom/prisma/enums";

export type McpAuthentication = {
  userId: number;
  clientId: string;
  scopes: ReadonlySet<AccessScope>;
};

export function readBearerToken(authorizationHeader: string | null): string | null {
  if (!authorizationHeader) return null;
  const [scheme, token] = authorizationHeader.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  return token;
}

// Only tokens issued for the MCP server (aud) and on behalf of a user are accepted: a team token
// has no user whose permissions the tools could apply.
export function authenticateMcpRequest(authorizationHeader: string | null): McpAuthentication | null {
  const token = readBearerToken(authorizationHeader);
  if (!token) return null;

  const verified = getOAuthService().verifyAccessToken(token, { audience: getMcpResourceUrl() });
  if (!verified?.userId) return null;

  return { userId: verified.userId, clientId: verified.clientId, scopes: new Set(verified.scopes) };
}

// RFC 9728 section 5.1: the challenge tells an MCP client where to discover how to sign in.
export function buildMcpAuthenticateHeader(params: { hadToken: boolean }): string {
  const parts = [`Bearer resource_metadata="${getProtectedResourceMetadataUrl()}"`];
  if (params.hadToken) {
    parts.push(`error="invalid_token"`, `error_description="The access token is invalid or expired"`);
  }
  return parts.join(", ");
}
