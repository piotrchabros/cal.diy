import { WEBAPP_URL } from "@calcom/lib/constants";
import { describe, expect, it } from "vitest";
import { getMcpResourceUrl, isMcpResource } from "./mcpResource";
import { buildAuthorizationServerMetadata, buildProtectedResourceMetadata } from "./oauthMetadata";
import { MCP_DEFAULT_SCOPES } from "./scopes";

describe("OAuth metadata", () => {
  it("describes Cal as an authorization server with PKCE and dynamic registration", () => {
    const metadata = buildAuthorizationServerMetadata();

    expect(metadata.issuer).toBe(WEBAPP_URL);
    expect(metadata.authorization_endpoint).toBe(`${WEBAPP_URL}/auth/oauth2/authorize`);
    expect(metadata.token_endpoint).toBe(`${WEBAPP_URL}/api/auth/oauth/token`);
    expect(metadata.registration_endpoint).toBe(`${WEBAPP_URL}/api/auth/oauth/register`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
    expect(metadata.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(metadata.scopes_supported).toEqual([...MCP_DEFAULT_SCOPES]);
  });

  it("points the MCP server at Cal as its authorization server", () => {
    const metadata = buildProtectedResourceMetadata();

    expect(metadata.resource).toBe(`${WEBAPP_URL}/api/mcp`);
    expect(metadata.authorization_servers).toEqual([WEBAPP_URL]);
  });

  it("recognises the MCP resource with or without a trailing slash", () => {
    expect(isMcpResource(getMcpResourceUrl())).toBe(true);
    expect(isMcpResource(`${getMcpResourceUrl()}/`)).toBe(true);
    expect(isMcpResource(`${WEBAPP_URL}/api/other`)).toBe(false);
  });
});
