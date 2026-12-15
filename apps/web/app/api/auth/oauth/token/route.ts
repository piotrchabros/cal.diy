import process from "node:process";
import { getOAuthService } from "@calcom/features/oauth/di/OAuthService.container";
import type { OAuth2Tokens } from "@calcom/features/oauth/services/OAuthService";
import { OAUTH_ERROR_REASONS } from "@calcom/features/oauth/services/OAuthService";
import { ErrorWithCode } from "@calcom/lib/errors";
import { getHttpStatusCode } from "@calcom/lib/server/getServerErrorFromUnknown";
import { OAUTH_CORS_HEADERS, oauthPreflightResponse } from "@lib/oauth/cors";
import { defaultResponderForAppDir } from "app/api/defaultResponderForAppDir";
import { parseUrlFormData } from "app/api/parseRequestData";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const TOKEN_RESPONSE_HEADERS = {
  ...OAUTH_CORS_HEADERS,
  "Content-Type": "application/json;charset=UTF-8",
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

function errorResponse(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status, headers: OAUTH_CORS_HEADERS });
}

type TokenRequestError = { error: string; status: number };

async function issueTokens(
  params: Record<string, string | undefined>
): Promise<{ tokens: OAuth2Tokens } | TokenRequestError> {
  const { code, client_id, client_secret, grant_type, redirect_uri, code_verifier, refresh_token, resource } =
    params;

  if (!client_id) return { error: "invalid_request", status: 400 };

  const oAuthService = getOAuthService();

  // Advertised as the single token endpoint in the authorization server metadata, so it serves both grants.
  if (grant_type === "refresh_token") {
    if (!refresh_token) return { error: "invalid_request", status: 400 };
    return {
      tokens: await oAuthService.refreshAccessToken(client_id, refresh_token, client_secret, resource),
    };
  }

  if (grant_type !== "authorization_code") return { error: "unsupported_grant_type", status: 400 };
  if (!code || !redirect_uri) return { error: "invalid_request", status: 400 };

  const tokens = await oAuthService.exchangeCodeForTokens(
    client_id,
    code,
    client_secret,
    redirect_uri,
    code_verifier,
    resource
  );
  return { tokens };
}

async function handler(req: NextRequest) {
  const params = await parseUrlFormData(req);

  if (!process.env.CALENDSO_ENCRYPTION_KEY) {
    return NextResponse.json(
      { message: OAUTH_ERROR_REASONS["encryption_key_missing"] },
      { status: 500, headers: OAUTH_CORS_HEADERS }
    );
  }

  try {
    const result = await issueTokens(params);
    if ("error" in result) return errorResponse(result.error, result.status);
    const { tokens } = result;

    return NextResponse.json(
      {
        access_token: tokens.accessToken,
        token_type: "bearer",
        refresh_token: tokens.refreshToken,
        expires_in: tokens.expiresIn,
        scope: tokens.scope,
      },
      { status: 200, headers: TOKEN_RESPONSE_HEADERS }
    );
  } catch (err) {
    if (err instanceof ErrorWithCode) {
      return errorResponse(err.message, getHttpStatusCode(err));
    }
  }
  return errorResponse("error_code_exchange", 500);
}

export const POST = defaultResponderForAppDir(handler);
export const OPTIONS = oauthPreflightResponse;
