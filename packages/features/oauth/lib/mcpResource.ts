import { WEBAPP_URL } from "@calcom/lib/constants";

export const MCP_ENDPOINT_PATH = "/api/mcp";

// The RFC 8707 resource identifier of the MCP server; access tokens for it carry it as their audience.
export function getMcpResourceUrl(): string {
  return `${WEBAPP_URL}${MCP_ENDPOINT_PATH}`;
}

export function isMcpResource(resource: string): boolean {
  return resource.replace(/\/+$/, "") === getMcpResourceUrl();
}
