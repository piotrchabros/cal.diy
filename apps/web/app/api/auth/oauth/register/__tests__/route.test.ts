import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../route";

const registerDynamicClient = vi.hoisted(() => vi.fn());

vi.mock("@calcom/features/oauth/di/OAuthService.container", () => ({
  getOAuthService: () => ({ registerDynamicClient }),
}));

vi.mock("@calcom/lib/checkRateLimitAndThrowError", () => ({
  checkRateLimitAndThrowError: vi.fn(async () => ({ success: true })),
}));

function registrationRequest(body: unknown): NextRequest {
  return new NextRequest("https://cal.example.com/api/auth/oauth/register", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

async function post(body: unknown) {
  const response = await POST(registrationRequest(body), { params: Promise.resolve({}) });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

describe("POST /api/auth/oauth/register", () => {
  beforeEach(() => {
    registerDynamicClient.mockReset();
  });

  it("registers a public client and answers with RFC 7591 metadata", async () => {
    registerDynamicClient.mockResolvedValue({
      clientId: "abc",
      clientName: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
      clientIdIssuedAt: 1797328800,
    });

    const result = await post({
      client_name: "Claude",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "client_secret_post",
    });

    expect(result.status).toBe(201);
    expect(result.body).toEqual({
      client_id: "abc",
      client_id_issued_at: 1797328800,
      client_name: "Claude",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(result.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(registerDynamicClient).toHaveBeenCalledWith({
      clientName: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    });
  });

  it("refuses a body without redirect URIs", async () => {
    const result = await post({ client_name: "Claude" });

    expect(result.status).toBe(400);
    expect(result.body.error).toBe("invalid_client_metadata");
    expect(registerDynamicClient).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON", async () => {
    const result = await post("redirect_uris=x");

    expect(result.status).toBe(400);
    expect(result.body.error).toBe("invalid_client_metadata");
  });

  it("refuses grants other than the authorization code", async () => {
    const result = await post({
      redirect_uris: ["http://localhost:3000/cb"],
      grant_types: ["client_credentials"],
    });

    expect(result.status).toBe(400);
    expect(result.body.error).toBe("invalid_client_metadata");
  });

  it("answers invalid_redirect_uri when the service refuses a redirect URI", async () => {
    registerDynamicClient.mockRejectedValue(
      new ErrorWithCode(ErrorCode.BadRequest, "invalid_redirect_uri", { reason: "redirect_uri_not_allowed" })
    );

    const result = await post({ redirect_uris: ["https://evil.example.com/cb"] });

    expect(result.status).toBe(400);
    expect(result.body.error).toBe("invalid_redirect_uri");
  });
});
