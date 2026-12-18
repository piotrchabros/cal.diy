import { APP_NAME } from "@calcom/lib/constants";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpContext } from "../context/createMcpContext";
import { SETUP_SCOPES } from "../tools/setupStatusTool";

const ONBOARDING_STEPS = `Guide me, step by step, through setting up my ${APP_NAME} account with the ${APP_NAME} tools. Talk to me in the language I write in. Ask one or two questions at a time, suggest sensible defaults I can accept with a word, and never make up details I did not give. Before anything that deletes, or that emails other people, ask me first.

Start by calling whoami and get_setup_status, then tell me in a few lines what is already set up and what we will do.

1. Event types, one at a time. Offer to create a new one (name, duration, where it happens, a short description) or to set up one I already have. Suggest a video location the notetaker can join, such as Google Meet or Microsoft Teams, but go with my choice. Create it with create_event_type or change it with update_event_type.

2. Right after each event type is created, before the next one, set up its calendars and availability:
   a. Calendars: call list_connected_calendars. If I have none, or want another account, give me the link from get_calendar_connect_links, wait until I say I connected it, then list again. Ask which calendars should block bookings when I am busy: for all my event types (set_calendar_conflict_check) or only for this one (set_calendar_conflict_check with its eventTypeId, then update_event_type with useEventLevelSelectedCalendars true). Ask which calendar its bookings should be added to and set it with set_destination_calendar and the eventTypeId.
   b. Availability: show my schedules from list_availability_schedules and ask when this event type can be booked. Use an existing schedule (update_event_type with scheduleId) or create one for it with create_availability_schedule and its eventTypeId; set the time zone and any days off as date overrides. Ask about minimum notice and buffers between meetings.
   c. Give me a short summary with the booking link, then ask whether to set up another event type. If yes, go back to step 1.

3. Notetaker, once every event type is done:
   a. For each event type, ask whether the notetaker should join its bookings and turn it on with set_notetaker_event_type_default. If the event type's location does not support it, say why and offer to change the location.
   b. Calendar auto-join: explain that the notetaker can join every meeting with a video link in a whole calendar, whatever booked it, not only these event types. Show list_notetaker_calendar_auto_join and ask which calendars it should join all meetings of. A calendar must block bookings first, so turn that on with set_calendar_conflict_check if needed, then call set_notetaker_calendar_auto_join for each. Ask whether to keep the notes to me or share them with a team from teamOptions.

4. Finish with a summary: each event type with its booking link, schedule, calendars and notetaker, the calendars the notetaker joins, and anything left to do.`;

function missingPermissionsNote(context: McpContext): string {
  const missing = SETUP_SCOPES.filter((scope) => !context.scopes.has(scope));
  if (missing.length === 0) return "";
  return `\n\nThis connection lacks permissions the setup needs (${missing.join(", ")}), so some tools are missing. Tell me first to reconnect the ${APP_NAME} MCP server and accept the new permissions (in Claude Code: /mcp, choose the server, then authenticate again), and set up what the current permissions allow until then.`;
}

export const ONBOARDING_PROMPT_NAME = "onboarding";

export function registerOnboardingPrompt(server: McpServer, context: McpContext): void {
  server.registerPrompt(
    ONBOARDING_PROMPT_NAME,
    {
      title: `Set up ${APP_NAME}`,
      description:
        "Walks you through creating event types, then for each one its calendars and availability, and finally turning on the notetaker for event types and for whole calendars.",
    },
    (): GetPromptResult => ({
      description: `Set up your ${APP_NAME} account`,
      messages: [
        { role: "user", content: { type: "text", text: ONBOARDING_STEPS + missingPermissionsNote(context) } },
      ],
    })
  );
}
