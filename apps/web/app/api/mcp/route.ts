import { checkRateLimitAndThrowError } from "@calcom/lib/checkRateLimitAndThrowError";
import { HttpError } from "@calcom/lib/http-error";
import logger from "@calcom/lib/logger";
import {
  authenticateMcpRequest,
  buildMcpAuthenticateHeader,
  readBearerToken,
} from "@calcom/web/modules/mcp/auth/authenticateMcpRequest";
import { createMcpContext } from "@calcom/web/modules/mcp/context/createMcpContext";
import { createCalMcpServer } from "@calcom/web/modules/mcp/server/createCalMcpServer";
import { OAUTH_CORS_HEADERS, oauthPreflightResponse } from "@lib/oauth/cors";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const log = logger.getSubLogger({ prefix: ["mcp"] });

export const dynamic = "force-dynamic";

const MCP_RESPONSE_HEADERS = {
  ...OAUTH_CORS_HEADERS,
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Cache-Control": "no-store",
};

function withHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(MCP_RESPONSE_HEADERS)) response.headers.set(name, value);
  return response;
}

function unauthorized(hadToken: boolean): NextResponse {
  return NextResponse.json(
    { error: hadToken ? "invalid_token" : "unauthorized" },
    {
      status: 401,
      headers: { ...MCP_RESPONSE_HEADERS, "WWW-Authenticate": buildMcpAuthenticateHeader({ hadToken }) },
    }
  );
}

// Stateless Streamable HTTP: each POST carries one JSON-RPC message and gets a JSON answer, so no
// session has to survive between requests or instances.
async function handleMcpPost(req: NextRequest): Promise<Response> {
  const authorization = req.headers.get("authorization");
  const authentication = authenticateMcpRequest(authorization);
  if (!authentication) return unauthorized(readBearerToken(authorization) !== null);

  try {
    await checkRateLimitAndThrowError({
      rateLimitingType: "core",
      identifier: `api:mcp-user:${authentication.userId}`,
    });
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 429) {
      return NextResponse.json({ error: error.message }, { status: 429, headers: MCP_RESPONSE_HEADERS });
    }
    throw error;
  }

  const context = await createMcpContext({
    userId: authentication.userId,
    scopes: authentication.scopes,
    headers: req.headers,
  });
  if (!context) return unauthorized(true);

  const server = createCalMcpServer(context);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    return withHeaders(response);
  } catch (error) {
    log.error("MCP request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null },
      { status: 500, headers: MCP_RESPONSE_HEADERS }
    );
  } finally {
    await server.close();
  }
}

function methodNotAllowed(): NextResponse {
  return NextResponse.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null },
    { status: 405, headers: { ...MCP_RESPONSE_HEADERS, Allow: "POST, OPTIONS" } }
  );
}

export const POST = handleMcpPost;
export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = oauthPreflightResponse;
