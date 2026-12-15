import { APP_NAME, WEBAPP_URL } from "@calcom/lib/constants";
import { getMcpResourceUrl } from "./mcpResource";
import { MCP_DEFAULT_SCOPES } from "./scopes";

export const OAUTH_AUTHORIZE_PATH = "/auth/oauth2/authorize";
export const OAUTH_TOKEN_PATH = "/api/auth/oauth/token";
export const OAUTH_REGISTRATION_PATH = "/api/auth/oauth/register";

// RFC 8414 Authorization Server Metadata
export function buildAuthorizationServerMetadata() {
  return {
    issuer: WEBAPP_URL,
    authorization_endpoint: `${WEBAPP_URL}${OAUTH_AUTHORIZE_PATH}`,
    token_endpoint: `${WEBAPP_URL}${OAUTH_TOKEN_PATH}`,
    registration_endpoint: `${WEBAPP_URL}${OAUTH_REGISTRATION_PATH}`,
    scopes_supported: [...MCP_DEFAULT_SCOPES],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    code_challenge_methods_supported: ["S256"],
  };
}

// RFC 9728 Protected Resource Metadata of the MCP server
export function buildProtectedResourceMetadata() {
  return {
    resource: getMcpResourceUrl(),
    authorization_servers: [WEBAPP_URL],
    scopes_supported: [...MCP_DEFAULT_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: APP_NAME,
  };
}

export function getProtectedResourceMetadataUrl(): string {
  return `${WEBAPP_URL}/.well-known/oauth-protected-resource`;
}
