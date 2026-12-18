import { ErrorWithCode } from "@calcom/lib/errors";
import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext } from "../context/createMcpContext";
import { registerScopedTool } from "./registerScopedTool";

const eventTypeIdSchema = z.number().int().positive();

export function registerNotetakerSettingsTools(server: McpServer, context: McpContext): void {
  const { caller } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "get_notetaker_event_type_default",
      title: "Notetaker default of an event type",
      description:
        "Says whether the notetaker joins new bookings of an event type by default, and if it cannot, why (such as a location it does not support).",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: { eventTypeId: eventTypeIdSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ eventTypeId }) => caller.viewer.notetaker.getEventTypeDefault({ eventTypeId })
  );

  registerScopedTool(
    server,
    context,
    {
      name: "set_notetaker_event_type_default",
      title: "Turn the notetaker on for an event type",
      description:
        "Makes the notetaker join, or not join, every new booking of an event type the user owns. The meeting needs a video location the notetaker supports, such as Google Meet, Microsoft Teams or Zoom.",
      scope: AccessScope.WRITE_NOTETAKER,
      inputSchema: { eventTypeId: eventTypeIdSchema, enabled: z.boolean() },
    },
    async ({ eventTypeId, enabled }) =>
      caller.viewer.notetaker.setEventTypeDefault({ eventTypeId, enabledByDefault: enabled })
  );

  registerScopedTool(
    server,
    context,
    {
      name: "list_notetaker_calendar_auto_join",
      title: "Notetaker auto-join per calendar",
      description:
        "Lists the calendars checked for conflicts and whether the notetaker joins every meeting with a video link in each, whatever booked it. Only those calendars can have auto-join. Also lists the teams the notes can be shared with.",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const settings = await caller.viewer.notetaker.listCalendarAutoJoin();
      return {
        available: settings.available,
        teamOptions: settings.teamOptions,
        calendars: settings.calendars.map(({ selectedCalendarId: _id, ...calendar }) => calendar),
      };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "set_notetaker_calendar_auto_join",
      title: "Notetaker auto-join for a calendar",
      description:
        "Makes the notetaker join, or stop joining, every meeting with a video link in a connected calendar, including meetings not booked through Cal. The calendar must be checked for conflicts first (set_calendar_conflict_check). sharingTeamId shares the notes with a team's members.",
      scope: AccessScope.WRITE_NOTETAKER,
      inputSchema: {
        externalId: z.string().min(1).max(1024).describe("The calendar's externalId"),
        enabled: z.boolean(),
        sharingTeamId: z
          .number()
          .int()
          .positive()
          .nullable()
          .default(null)
          .describe("A team from teamOptions; null keeps the notes to the user"),
      },
    },
    async ({ externalId, enabled, sharingTeamId }) => {
      const settings = await caller.viewer.notetaker.listCalendarAutoJoin();
      if (!settings.available) {
        throw ErrorWithCode.Factory.Forbidden("Calendar auto-join is not available for this user");
      }
      const calendar = settings.calendars.find((candidate) => candidate.externalId === externalId);
      if (!calendar) {
        throw ErrorWithCode.Factory.BadRequest(
          `Calendar ${externalId} is not checked for conflicts; turn that on with set_calendar_conflict_check first`
        );
      }
      await caller.viewer.notetaker.setCalendarAutoJoin({
        selectedCalendarId: calendar.selectedCalendarId,
        enabled,
        sharingTeamId,
      });
      return { externalId, integration: calendar.integration, enabled, sharingTeamId };
    }
  );
}
