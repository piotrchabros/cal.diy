import { NextResponse } from "next/server";

// OAuth discovery, registration and token endpoints are called by browser-based MCP clients
// (e.g. the MCP Inspector) from other origins. None of them read cookies, so a wildcard origin
// grants nothing beyond what a server-side client can already do.
export const OAUTH_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function oauthPreflightResponse(): NextResponse {
  return new NextResponse(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}
