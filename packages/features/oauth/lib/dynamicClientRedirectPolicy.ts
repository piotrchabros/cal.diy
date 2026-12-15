import process from "node:process";

// Anyone can register a client (RFC 7591), so the redirect URIs are the only thing that keeps an
// attacker from registering a look-alike client that sends authorization codes to their own server.
// Only Claude's callbacks and loopback addresses (native clients such as Claude Code, RFC 8252) are
// accepted unless the operator lists more in MCP_OAUTH_ALLOWED_REDIRECT_URIS.
const DEFAULT_ALLOWED_REDIRECT_URIS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function getConfiguredRedirectUris(): string[] {
  const configured = process.env.MCP_OAUTH_ALLOWED_REDIRECT_URIS ?? "";
  return configured
    .split(",")
    .map((uri) => uri.trim())
    .filter((uri) => uri.length > 0);
}

function parseUrl(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

export function isAllowedDynamicClientRedirectUri(uri: string): boolean {
  const url = parseUrl(uri);
  if (!url || url.hash || url.username || url.password) return false;

  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return true;

  const allowed = [...DEFAULT_ALLOWED_REDIRECT_URIS, ...getConfiguredRedirectUris()];
  return allowed.includes(uri);
}
