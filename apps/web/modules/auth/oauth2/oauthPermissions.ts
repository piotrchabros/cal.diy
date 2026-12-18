import { resolveRequestedScopes } from "@calcom/features/oauth/lib/scopes";
import type { AccessScope } from "@calcom/prisma/enums";

const SCOPE_PERMISSION_KEYS: Record<AccessScope, string> = {
  READ_PROFILE: "oauth_scope_read_profile",
  READ_BOOKING: "oauth_scope_read_booking",
  WRITE_BOOKING: "oauth_scope_write_booking",
  READ_NOTETAKER: "oauth_scope_read_notetaker",
  WRITE_NOTETAKER: "oauth_scope_write_notetaker",
  READ_RECORDING: "oauth_scope_read_recording",
  WRITE_EVENT_TYPE: "oauth_scope_write_event_type",
  WRITE_AVAILABILITY: "oauth_scope_write_availability",
  READ_CALENDAR: "oauth_scope_read_calendar",
  WRITE_CALENDAR: "oauth_scope_write_calendar",
};

// What clients created in Cal have always shown, whatever scopes they request.
const CAL_CLIENT_PERMISSION_KEYS = [
  "see_personal_info",
  "see_primary_email_address",
  "access_event_type",
  "access_availability",
  "access_bookings",
];

// A dynamically registered client is shown exactly the scopes it will get, so the user can judge
// a client that registered itself.
export function getOAuthPermissionKeys(params: {
  requestedScopes: string[];
  isDynamicallyRegistered: boolean;
}): string[] {
  if (!params.isDynamicallyRegistered) return CAL_CLIENT_PERMISSION_KEYS;

  const resolution = resolveRequestedScopes({
    requested: params.requestedScopes,
    isDynamicallyRegistered: true,
  });
  if (!resolution.ok) return [];
  return resolution.scopes.map((scope) => SCOPE_PERMISSION_KEYS[scope]);
}

export function getRedirectHost(redirectUri: string): string {
  try {
    return new URL(redirectUri).host;
  } catch {
    return redirectUri;
  }
}
