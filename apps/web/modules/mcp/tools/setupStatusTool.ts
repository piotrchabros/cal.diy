import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpContext } from "../context/createMcpContext";
import { registerScopedTool } from "./registerScopedTool";

// Each personal event type costs two lookups; onboarding accounts have a handful.
const MAX_DETAILED_EVENT_TYPES = 20;

// Every scope the onboarding uses; a client connected before they existed has to sign in again.
export const SETUP_SCOPES: readonly AccessScope[] = [
  AccessScope.READ_PROFILE,
  AccessScope.READ_BOOKING,
  AccessScope.WRITE_EVENT_TYPE,
  AccessScope.WRITE_AVAILABILITY,
  AccessScope.READ_CALENDAR,
  AccessScope.WRITE_CALENDAR,
  AccessScope.READ_NOTETAKER,
  AccessScope.WRITE_NOTETAKER,
];

export function registerSetupStatusTool(server: McpServer, context: McpContext): void {
  const { caller, scopes } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "get_setup_status",
      title: "Account setup status",
      description:
        "Summarises how far the user's account is set up: event types with their schedule, calendar and notetaker default, availability schedules, connected calendars and notetaker auto-join per calendar, and the permissions this connection lacks for setting it up.",
      scope: AccessScope.READ_BOOKING,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const canReadNotetaker = scopes.has(AccessScope.READ_NOTETAKER);
      const [eventTypes, { schedules }, calendars, autoJoin] = await Promise.all([
        caller.viewer.eventTypes.listWithTeam(),
        caller.viewer.availability.list(),
        scopes.has(AccessScope.READ_CALENDAR) ? caller.viewer.calendars.connectedCalendars({}) : null,
        canReadNotetaker ? caller.viewer.notetaker.listCalendarAutoJoin() : null,
      ]);

      const personalEventTypes = eventTypes.filter((eventType) => !eventType.team);
      const detailed = await Promise.all(
        personalEventTypes.slice(0, MAX_DETAILED_EVENT_TYPES).map(async (eventType) => {
          const [{ eventType: details, destinationCalendar }, notetakerDefault] = await Promise.all([
            caller.viewer.eventTypes.get({ id: eventType.id }),
            canReadNotetaker
              ? caller.viewer.notetaker.getEventTypeDefault({ eventTypeId: eventType.id })
              : null,
          ]);
          return {
            id: eventType.id,
            title: eventType.title,
            slug: eventType.slug,
            length: details.length,
            locations: details.locations.map((location) => location.type),
            scheduleId: details.schedule,
            useEventLevelSelectedCalendars: details.useEventLevelSelectedCalendars,
            destinationCalendar: destinationCalendar?.externalId ?? null,
            notetakerEnabledByDefault: notetakerDefault?.enabledByDefault ?? null,
            notetakerUnavailableReason: notetakerDefault?.unavailableReason ?? null,
          };
        })
      );

      return {
        eventTypes: detailed,
        moreEventTypes: Math.max(0, personalEventTypes.length - MAX_DETAILED_EVENT_TYPES),
        teamEventTypes: eventTypes.length - personalEventTypes.length,
        availabilitySchedules: schedules.map((schedule) => ({
          id: schedule.id,
          name: schedule.name,
          isDefault: schedule.isDefault,
          timeZone: schedule.timeZone,
        })),
        calendarAccounts: calendars
          ? calendars.connectedCalendars.map((connection) => ({
              app: connection.integration.title ?? connection.integration.slug,
              account: connection.primary?.email ?? null,
              error: connection.error?.message ?? null,
              calendarsCheckedForConflicts: (connection.calendars ?? []).filter(
                (calendar) => calendar.isSelected
              ).length,
            }))
          : null,
        notetakerCalendarAutoJoin: autoJoin
          ? {
              available: autoJoin.available,
              enabledFor: autoJoin.calendars
                .filter((calendar) => calendar.enabled)
                .map((calendar) => calendar.externalId),
            }
          : null,
        missingPermissions: SETUP_SCOPES.filter((scope) => !scopes.has(scope)),
      };
    }
  );
}
