import { WEBAPP_URL } from "@calcom/lib/constants";
import slugify from "@calcom/lib/slugify";
import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpCaller, McpContext } from "../context/createMcpContext";
import { registerScopedTool } from "./registerScopedTool";

const MAX_DURATION_MINUTES = 24 * 60;

const locationSchema = z.object({
  type: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'Where the meeting happens: "integrations:daily" (Cal Video), "integrations:google:meet", "integrations:office365_video" (Microsoft Teams), "integrations:zoom", "inPerson" (with address), "link" (with link), "userPhone" (the host calls, with hostPhoneNumber), "phone" (the attendee gives a number) or "attendeeInPerson" (the attendee gives an address). Conferencing apps must be installed first.'
    ),
  address: z.string().max(500).optional(),
  link: z.string().url().optional(),
  hostPhoneNumber: z.string().max(50).optional(),
});

// Settings both create and update accept. All optional, so update changes only what is passed.
const eventTypeSettingsShape = {
  description: z.string().max(10_000).nullable().optional(),
  hidden: z.boolean().optional().describe("Hidden event types are not listed on the public profile"),
  locations: z.array(locationSchema).max(10).optional(),
  scheduleId: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe("Availability schedule to use; null uses the user's default schedule"),
  minimumBookingNotice: z.number().int().min(0).optional().describe("Minutes"),
  beforeEventBuffer: z.number().int().min(0).max(MAX_DURATION_MINUTES).optional().describe("Minutes"),
  afterEventBuffer: z.number().int().min(0).max(MAX_DURATION_MINUTES).optional().describe("Minutes"),
  slotInterval: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe("Minutes between offered start times; null uses the duration"),
};

type EventTypeDetails = Awaited<ReturnType<McpCaller["viewer"]["eventTypes"]["get"]>>;

function toEventTypeDetails(details: EventTypeDetails) {
  const { eventType, destinationCalendar } = details;
  const owner = eventType.team
    ? null
    : eventType.users.find((candidate) => candidate.id === eventType.userId);
  return {
    id: eventType.id,
    title: eventType.title,
    slug: eventType.slug,
    description: eventType.description,
    length: eventType.length,
    hidden: eventType.hidden,
    locations: eventType.locations,
    scheduleId: eventType.schedule,
    minimumBookingNotice: eventType.minimumBookingNotice,
    beforeEventBuffer: eventType.beforeEventBuffer,
    afterEventBuffer: eventType.afterEventBuffer,
    slotInterval: eventType.slotInterval,
    requiresConfirmation: eventType.requiresConfirmation,
    useEventLevelSelectedCalendars: eventType.useEventLevelSelectedCalendars,
    destinationCalendar: destinationCalendar
      ? { integration: destinationCalendar.integration, externalId: destinationCalendar.externalId }
      : null,
    team: eventType.team ? { id: eventType.team.id, name: eventType.team.name } : null,
    bookingUrl: owner?.username ? `${WEBAPP_URL}/${owner.username}/${eventType.slug}` : null,
  };
}

export function registerEventTypeTools(server: McpServer, context: McpContext): void {
  const { caller, user } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "get_event_type",
      title: "Get an event type",
      description:
        "Returns one event type with its settings: duration, locations, availability schedule, buffers, notice and the calendar new bookings are added to.",
      scope: AccessScope.READ_BOOKING,
      inputSchema: { eventTypeId: z.number().int().positive() },
      annotations: { readOnlyHint: true },
    },
    async ({ eventTypeId }) => toEventTypeDetails(await caller.viewer.eventTypes.get({ id: eventTypeId }))
  );

  registerScopedTool(
    server,
    context,
    {
      name: "create_event_type",
      title: "Create an event type",
      description:
        "Creates a personal event type people can book, such as a 30 minute intro call. The slug is made from the title unless given. Returns the new event type with its booking link.",
      scope: AccessScope.WRITE_EVENT_TYPE,
      inputSchema: {
        title: z.string().trim().min(1).max(255),
        slug: z.string().trim().min(1).max(255).optional().describe("URL part of the booking link"),
        length: z.number().int().min(1).max(MAX_DURATION_MINUTES).describe("Duration in minutes"),
        ...eventTypeSettingsShape,
      },
    },
    async ({ scheduleId, slotInterval, ...input }) => {
      const { eventType } = await caller.viewer.eventTypesHeavy.create({
        ...input,
        slug: slugify(input.slug ?? input.title),
        scheduleId: scheduleId ?? undefined,
        slotInterval: slotInterval ?? undefined,
      });
      return {
        id: eventType.id,
        title: eventType.title,
        slug: eventType.slug,
        length: eventType.length,
        bookingUrl: user.username ? `${WEBAPP_URL}/${user.username}/${eventType.slug}` : null,
      };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "update_event_type",
      title: "Update an event type",
      description:
        "Changes the settings of an event type; only the fields passed change. Set scheduleId to give it its own availability schedule. Returns the updated event type.",
      scope: AccessScope.WRITE_EVENT_TYPE,
      inputSchema: {
        eventTypeId: z.number().int().positive(),
        title: z.string().trim().min(1).max(255).optional(),
        slug: z.string().trim().min(1).max(255).optional(),
        length: z.number().int().min(1).max(MAX_DURATION_MINUTES).optional().describe("Minutes"),
        requiresConfirmation: z
          .boolean()
          .optional()
          .describe("The user must accept each booking before it is confirmed"),
        useEventLevelSelectedCalendars: z
          .boolean()
          .optional()
          .describe(
            "true checks only the calendars chosen for this event type for conflicts; false checks the user's calendars"
          ),
        ...eventTypeSettingsShape,
      },
    },
    async ({ eventTypeId, slug, ...changes }) => {
      await caller.viewer.eventTypesHeavy.update({
        id: eventTypeId,
        ...changes,
        ...(slug !== undefined && { slug: slugify(slug) }),
      });
      return toEventTypeDetails(await caller.viewer.eventTypes.get({ id: eventTypeId }));
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "delete_event_type",
      title: "Delete an event type",
      description:
        "Deletes an event type, so its booking link stops working. Existing bookings stay. Confirm with the user first.",
      scope: AccessScope.WRITE_EVENT_TYPE,
      inputSchema: { eventTypeId: z.number().int().positive() },
      annotations: { destructiveHint: true },
    },
    async ({ eventTypeId }) => {
      await caller.viewer.eventTypes.delete({ id: eventTypeId });
      return { deleted: true, eventTypeId };
    }
  );
}
