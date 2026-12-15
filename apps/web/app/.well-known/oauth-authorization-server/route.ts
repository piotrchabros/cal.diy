import { buildAuthorizationServerMetadata } from "@calcom/features/oauth/lib/oauthMetadata";
import { OAUTH_CORS_HEADERS, oauthPreflightResponse } from "@lib/oauth/cors";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET(): NextResponse {
  return NextResponse.json(buildAuthorizationServerMetadata(), { headers: OAUTH_CORS_HEADERS });
}

export const OPTIONS = oauthPreflightResponse;
