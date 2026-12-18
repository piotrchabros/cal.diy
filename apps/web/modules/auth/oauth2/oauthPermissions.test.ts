import { describe, expect, it } from "vitest";
import { getOAuthPermissionKeys, getRedirectHost } from "./oauthPermissions";

describe("getOAuthPermissionKeys", () => {
  it("keeps the permissions clients created in Cal have always shown", () => {
    expect(
      getOAuthPermissionKeys({ requestedScopes: ["READ_BOOKING"], isDynamicallyRegistered: false })
    ).toEqual([
      "see_personal_info",
      "see_primary_email_address",
      "access_event_type",
      "access_availability",
      "access_bookings",
    ]);
  });

  it("shows a dynamically registered client exactly the scopes it asked for", () => {
    expect(
      getOAuthPermissionKeys({
        requestedScopes: ["READ_NOTETAKER", "READ_RECORDING"],
        isDynamicallyRegistered: true,
      })
    ).toEqual(["oauth_scope_read_notetaker", "oauth_scope_read_recording"]);
  });

  it("shows every MCP scope when a dynamically registered client asked for none", () => {
    expect(getOAuthPermissionKeys({ requestedScopes: [], isDynamicallyRegistered: true })).toEqual([
      "oauth_scope_read_profile",
      "oauth_scope_read_booking",
      "oauth_scope_write_booking",
      "oauth_scope_read_notetaker",
      "oauth_scope_write_notetaker",
      "oauth_scope_read_recording",
      "oauth_scope_write_event_type",
      "oauth_scope_write_availability",
      "oauth_scope_read_calendar",
      "oauth_scope_write_calendar",
    ]);
  });

  it("shows nothing for unknown scopes, which authorization refuses anyway", () => {
    expect(getOAuthPermissionKeys({ requestedScopes: ["ADMIN"], isDynamicallyRegistered: true })).toEqual([]);
  });
});

describe("getRedirectHost", () => {
  it("returns the host the user will be sent to", () => {
    expect(getRedirectHost("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(getRedirectHost("http://localhost:33418/callback")).toBe("localhost:33418");
  });
});
