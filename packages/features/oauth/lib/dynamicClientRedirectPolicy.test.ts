import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedDynamicClientRedirectUri } from "./dynamicClientRedirectPolicy";

describe("isAllowedDynamicClientRedirectUri", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
    "http://localhost:33418/callback",
    "http://127.0.0.1:5000/oauth/callback",
    "http://[::1]:8080/callback",
  ])("allows %s", (uri) => {
    expect(isAllowedDynamicClientRedirectUri(uri)).toBe(true);
  });

  it.each([
    "https://evil.example.com/callback",
    "https://claude.ai.evil.example.com/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback/../steal",
    "https://localhost/callback",
    "http://localhost:3000/callback#fragment",
    "http://user:pass@localhost:3000/callback",
    "javascript:alert(1)",
    "not a url",
  ])("refuses %s", (uri) => {
    expect(isAllowedDynamicClientRedirectUri(uri)).toBe(false);
  });

  it("allows the exact URIs an operator lists", () => {
    vi.stubEnv("MCP_OAUTH_ALLOWED_REDIRECT_URIS", "https://mcp.example.com/cb, https://other.example.com/cb");

    expect(isAllowedDynamicClientRedirectUri("https://mcp.example.com/cb")).toBe(true);
    expect(isAllowedDynamicClientRedirectUri("https://other.example.com/cb")).toBe(true);
    expect(isAllowedDynamicClientRedirectUri("https://mcp.example.com/cb2")).toBe(false);
  });
});
