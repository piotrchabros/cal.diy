import { SelectedCalendarRepository } from "@calcom/features/selectedCalendar/repositories/SelectedCalendarRepository";
import { WEBAPP_URL } from "@calcom/lib/constants";
import { ErrorWithCode } from "@calcom/lib/errors";
import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpCaller, McpContext } from "../context/createMcpContext";
import { registerScopedTool } from "./registerScopedTool";

const externalIdSchema = z
  .string()
  .min(1)
  .max(1024)
  .describe("A calendar's externalId from list_connected_calendars");
const eventTypeIdSchema = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("Applies to this event type only; omit for the user's settings");

type ConnectedCalendars = Awaited<ReturnType<McpCaller["viewer"]["calendars"]["connectedCalendars"]>>;

function toConnectionSummary(result: ConnectedCalendars) {
  return {
    connections: result.connectedCalendars.map((connection) => ({
      credentialId: connection.credentialId,
      app: connection.integration.title ?? connection.integration.slug,
      account: connection.primary?.email ?? null,
      error: connection.error?.message ?? null,
      calendars: (connection.calendars ?? []).map((calendar) => ({
        externalId: calendar.externalId,
        integration: calendar.integration,
        name: calendar.name ?? null,
        primary: Boolean(calendar.primary),
        readOnly: Boolean(calendar.readOnly),
        checkedForConflicts: Boolean(calendar.isSelected),
      })),
    })),
    destinationCalendar: result.destinationCalendar
      ? {
          integration: result.destinationCalendar.integration,
          externalId: result.destinationCalendar.externalId,
          name: result.destinationCalendar.name ?? null,
        }
      : null,
  };
}

async function findConnectedCalendar(caller: McpCaller, externalId: string, eventTypeId: number | undefined) {
  const result = await caller.viewer.calendars.connectedCalendars({ eventTypeId: eventTypeId ?? null });
  for (const connection of result.connectedCalendars) {
    const calendar = connection.calendars?.find((candidate) => candidate.externalId === externalId);
    if (calendar) return calendar;
  }
  throw ErrorWithCode.Factory.NotFound(`Calendar ${externalId} is not one of the user's connected calendars`);
}

export function registerCalendarConnectionTools(server: McpServer, context: McpContext): void {
  const { caller, user } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "list_connected_calendars",
      title: "List connected calendars",
      description:
        "Lists the calendar accounts the user connected (Google, Outlook, Apple and others) with each of their calendars: whether it is checked for conflicts, so busy times there block bookings, and which calendar new bookings are added to. With eventTypeId, shows that event type's choices.",
      scope: AccessScope.READ_CALENDAR,
      inputSchema: { eventTypeId: eventTypeIdSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ eventTypeId }) =>
      toConnectionSummary(
        await caller.viewer.calendars.connectedCalendars({ eventTypeId: eventTypeId ?? null })
      )
  );

  registerScopedTool(
    server,
    context,
    {
      name: "get_calendar_connect_links",
      title: "Links to connect a calendar",
      description:
        "Returns, for each calendar app, the page where the user connects an account in the browser (connecting needs their consent there, it cannot be done here) and whether they already did. Afterwards, list_connected_calendars shows the new calendars.",
      scope: AccessScope.READ_CALENDAR,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { items } = await caller.viewer.apps.integrations({ variant: "calendar", onlyInstalled: false });
      return items.map((app) => ({
        app: app.name,
        slug: app.slug,
        connectedAccounts: app.userCredentialIds.length,
        connectUrl: `${WEBAPP_URL}/apps/${app.slug}`,
      }));
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "set_calendar_conflict_check",
      title: "Check a calendar for conflicts",
      description:
        "Turns on or off checking a connected calendar for conflicts: while on, its busy times block bookings. With eventTypeId it changes the event type's own list, which is used once update_event_type sets useEventLevelSelectedCalendars. Turning off a calendar of the user's settings also stops the notetaker joining its meetings.",
      scope: AccessScope.WRITE_CALENDAR,
      inputSchema: { externalId: externalIdSchema, enabled: z.boolean(), eventTypeId: eventTypeIdSchema },
    },
    async ({ externalId, enabled, eventTypeId }) => {
      // Throws for an event type the user cannot edit, before anything is written for it.
      if (eventTypeId) await caller.viewer.eventTypes.get({ id: eventTypeId });
      // Only calendars of the user's own connections are listed, so the credential is theirs.
      const calendar = await findConnectedCalendar(caller, externalId, eventTypeId);

      if (enabled && !calendar.isSelected) {
        await SelectedCalendarRepository.upsert({
          userId: user.id,
          integration: calendar.integration,
          externalId: calendar.externalId,
          credentialId: calendar.credentialId,
          delegationCredentialId: calendar.delegationCredentialId,
          eventTypeId: eventTypeId ?? null,
        });
      }
      if (!enabled && calendar.isSelected) {
        await SelectedCalendarRepository.delete({
          where: {
            userId: user.id,
            integration: calendar.integration,
            externalId: calendar.externalId,
            eventTypeId: eventTypeId ?? null,
          },
        });
      }
      return { externalId, checkedForConflicts: enabled, eventTypeId: eventTypeId ?? null };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "set_destination_calendar",
      title: "Choose where bookings are added",
      description:
        "Chooses the connected calendar new bookings are added to, for all of the user's bookings or, with eventTypeId, for one event type. The calendar must not be read-only.",
      scope: AccessScope.WRITE_CALENDAR,
      inputSchema: { externalId: externalIdSchema, eventTypeId: eventTypeIdSchema },
    },
    async ({ externalId, eventTypeId }) => {
      if (eventTypeId) await caller.viewer.eventTypes.get({ id: eventTypeId });
      const calendar = await findConnectedCalendar(caller, externalId, eventTypeId);
      if (calendar.readOnly) {
        throw ErrorWithCode.Factory.BadRequest(
          `Calendar ${externalId} is read-only, bookings cannot be added to it`
        );
      }
      await caller.viewer.calendars.setDestinationCalendar({
        integration: calendar.integration,
        externalId: calendar.externalId,
        eventTypeId: eventTypeId ?? null,
      });
      return {
        destinationCalendar: { integration: calendar.integration, externalId },
        eventTypeId: eventTypeId ?? null,
      };
    }
  );
}
