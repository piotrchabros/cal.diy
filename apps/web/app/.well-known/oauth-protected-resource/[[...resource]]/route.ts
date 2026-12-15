import { buildProtectedResourceMetadata } from "@calcom/features/oauth/lib/oauthMetadata";
import { OAUTH_CORS_HEADERS, oauthPreflightResponse } from "@lib/oauth/cors";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Served at the root and with the resource path appended (RFC 9728 section 3.1), e.g.
// /.well-known/oauth-protected-resource/api/mcp, since MCP clients try both.
export function GET(): NextResponse {
  return NextResponse.json(buildProtectedResourceMetadata(), { headers: OAUTH_CORS_HEADERS });
}

export const OPTIONS = oauthPreflightResponse;
