import { getOAuthService } from "@calcom/features/oauth/di/OAuthService.container";
import { checkRateLimitAndThrowError } from "@calcom/lib/checkRateLimitAndThrowError";
import { ErrorWithCode } from "@calcom/lib/errors";
import getIP from "@calcom/lib/getIP";
import { piiHasher } from "@calcom/lib/server/PiiHasher";
import { OAUTH_CORS_HEADERS, oauthPreflightResponse } from "@lib/oauth/cors";
import { defaultResponderForAppDir } from "app/api/defaultResponderForAppDir";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";

// RFC 7591 client metadata. Only what Cal acts on is read; other fields are accepted and ignored.
const registrationSchema = z.object({
  redirect_uris: z.array(z.string().min(1).max(2048)).min(1),
  client_name: z.string().max(1000).optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

const GRANT_TYPES = ["authorization_code", "refresh_token"];

function registrationError(error: string, description: string): NextResponse {
  return NextResponse.json(
    { error, error_description: description },
    { status: 400, headers: OAUTH_CORS_HEADERS }
  );
}

async function handler(req: NextRequest) {
  await checkRateLimitAndThrowError({
    rateLimitingType: "core",
    identifier: `api:oauth-register-ip:${piiHasher.hash(getIP(req))}`,
  });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return registrationError("invalid_client_metadata", "The body must be a JSON object");
  }

  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    return registrationError("invalid_client_metadata", "redirect_uris is required");
  }

  const { grant_types, response_types } = parsed.data;
  if (grant_types && !grant_types.includes("authorization_code")) {
    return registrationError("invalid_client_metadata", "Only the authorization_code grant is supported");
  }
  if (response_types && !response_types.includes("code")) {
    return registrationError("invalid_client_metadata", "Only the code response type is supported");
  }

  try {
    const client = await getOAuthService().registerDynamicClient({
      clientName: parsed.data.client_name,
      redirectUris: parsed.data.redirect_uris,
    });

    // Always a public client with PKCE, whatever authentication method was asked for (RFC 7591 3.2.1).
    return NextResponse.json(
      {
        client_id: client.clientId,
        client_id_issued_at: client.clientIdIssuedAt,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: GRANT_TYPES,
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      { status: 201, headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof ErrorWithCode && error.message === "invalid_redirect_uri") {
      return registrationError(
        "invalid_redirect_uri",
        "Only Claude callbacks and loopback redirect URIs can be registered"
      );
    }
    throw error;
  }
}

export const POST = defaultResponderForAppDir(handler);
export const OPTIONS = oauthPreflightResponse;
