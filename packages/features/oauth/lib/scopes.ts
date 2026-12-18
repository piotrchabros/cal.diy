import { AccessScope } from "@calcom/prisma/enums";

const KNOWN_SCOPES: ReadonlySet<string> = new Set(Object.values(AccessScope));

// Everything the MCP server can do. A dynamically registered client that asks for no scope gets these,
// and the consent screen lists each of them, so the user still sees what they grant.
export const MCP_DEFAULT_SCOPES: readonly AccessScope[] = [
  AccessScope.READ_PROFILE,
  AccessScope.READ_BOOKING,
  AccessScope.WRITE_BOOKING,
  AccessScope.READ_NOTETAKER,
  AccessScope.WRITE_NOTETAKER,
  AccessScope.READ_RECORDING,
  AccessScope.WRITE_EVENT_TYPE,
  AccessScope.WRITE_AVAILABILITY,
  AccessScope.READ_CALENDAR,
  AccessScope.WRITE_CALENDAR,
];

// RFC 6749 separates scopes with spaces; Cal's own clients have always sent them comma separated.
export function parseScopeParam(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const scopes = raw.split(/[\s,]+/).filter((scope) => scope.length > 0);
  return Array.from(new Set(scopes));
}

export function isAccessScope(scope: string): scope is AccessScope {
  return KNOWN_SCOPES.has(scope);
}

export type ScopeResolution = { ok: true; scopes: AccessScope[] } | { ok: false; unknownScopes: string[] };

export function resolveRequestedScopes(params: {
  requested: readonly string[];
  isDynamicallyRegistered: boolean;
}): ScopeResolution {
  const unknownScopes = params.requested.filter((scope) => !isAccessScope(scope));
  if (unknownScopes.length > 0) return { ok: false, unknownScopes };

  const scopes = params.requested.filter(isAccessScope);
  if (scopes.length === 0 && params.isDynamicallyRegistered) {
    return { ok: true, scopes: [...MCP_DEFAULT_SCOPES] };
  }
  return { ok: true, scopes };
}
