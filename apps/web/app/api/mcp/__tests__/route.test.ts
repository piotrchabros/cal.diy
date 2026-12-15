import { getMcpResourceUrl } from "@calcom/features/oauth/lib/mcpResource";
import { WEBAPP_URL } from "@calcom/lib/constants";
import jwt from "jsonwebtoken";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../route";

const SECRET = "test-encryption-key-of-32-chars!";

const createMcpContext = vi.hoisted(() => vi.fn());

vi.mock("@calcom/web/modules/mcp/context/createMcpContext", () => ({ createMcpContext }));

vi.mock("@calcom/lib/checkRateLimitAndThrowError", () => ({
  checkRateLimitAndThrowError: vi.fn(async () => ({ success: true })),
}));

function signAccessToken(payload: Record<string, unknown>, audience?: string): string {
  return jwt.sign(
    { userId: 7, scope: ["READ_PROFILE"], token_type: "Access Token", clientId: "claude", ...payload },
    SECRET,
    { expiresIn: 60, ...(audience ? { audience } : {}) }
  );
}

function mcpRequest(token?: string, body: unknown = { jsonrpc: "2.0", id: 1, method: "tools/list" }) {
  return new NextRequest(`${WEBAPP_URL}/api/mcp`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

describe("/api/mcp", () => {
  beforeEach(() => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", SECRET);
    createMcpContext.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks a client without a token to sign in, pointing at the resource metadata", async () => {
    const response = await POST(mcpRequest());

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="${WEBAPP_URL}/.well-known/oauth-protected-resource"`
    );
    expect(createMcpContext).not.toHaveBeenCalled();
  });

  it("refuses a token that was not issued for the MCP server", async () => {
    const response = await POST(mcpRequest(signAccessToken({})));

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("refuses a token issued for a team rather than a user", async () => {
    const response = await POST(
      mcpRequest(signAccessToken({ userId: null, teamId: 3 }, getMcpResourceUrl()))
    );

    expect(response.status).toBe(401);
  });

  it("refuses a locked or deleted user", async () => {
    createMcpContext.mockResolvedValue(null);

    const response = await POST(mcpRequest(signAccessToken({}, getMcpResourceUrl())));

    expect(response.status).toBe(401);
  });

  it("answers MCP requests for a valid token with the tools of its scopes", async () => {
    const { fakeCaller, TEST_USER } = await import("@calcom/web/modules/mcp/__tests__/mcpTestClient");
    createMcpContext.mockImplementation(async ({ scopes }) => ({
      user: TEST_USER,
      scopes,
      caller: fakeCaller({}),
    }));

    const response = await POST(mcpRequest(signAccessToken({}, getMcpResourceUrl())));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(createMcpContext).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, scopes: new Set(["READ_PROFILE"]) })
    );
    expect(body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["whoami"]);
  });

  it("does not open a server-sent event stream", async () => {
    const response = await GET();

    expect(response.status).toBe(405);
  });
});
