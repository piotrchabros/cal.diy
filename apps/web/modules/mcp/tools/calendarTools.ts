import { WEBAPP_URL } from "@calcom/lib/constants";
import { ErrorWithCode } from "@calcom/lib/errors";
import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpCaller, McpContext } from "../context/createMcpContext";
import { registerScopedTool } from "./registerScopedTool";

const BOOKING_STATUSES = ["upcoming", "recurring", "past", "cancelled", "unconfirmed"] as const;
const MAX_PAGE_SIZE = 50;
const MAX_SLOT_RANGE_DAYS = 62;

type BookingListItem = Awaited<ReturnType<McpCaller["viewer"]["bookings"]["get"]>>["bookings"][number];

export function toBookingSummary(booking: BookingListItem) {
  return {
    uid: booking.uid,
    title: booking.title,
    status: booking.status,
    startTime: booking.startTime,
    endTime: booking.endTime,
    location: booking.location,
    eventType: booking.eventType
      ? { id: booking.eventType.id, title: booking.eventType.title, slug: booking.eventType.slug }
      : null,
    host: booking.user ? { name: booking.user.name, email: booking.user.email } : null,
    attendees: booking.attendees.map((attendee) => ({
      name: attendee.name,
      email: attendee.email,
      timeZone: attendee.timeZone,
      noShow: attendee.noShow,
    })),
    isRecorded: booking.isRecorded,
    url: `${WEBAPP_URL}/booking/${booking.uid}`,
  };
}

function toBookingDetails(booking: BookingListItem) {
  return {
    ...toBookingSummary(booking),
    description: booking.description,
    responses: booking.responses,
    cancellationReason: booking.cancellationReason,
    rejectionReason: booking.rejectionReason,
    rescheduled: booking.rescheduled,
    fromReschedule: booking.fromReschedule,
    recurringEventId: booking.recurringEventId,
    paid: booking.paid,
    createdAt: booking.createdAt,
  };
}

// Schedule times are stored as times of day on 1970-01-01 UTC.
function toTimeOfDay(value: Date): string {
  return value.toISOString().slice(11, 16);
}

export async function findBookingByUid(caller: McpCaller, bookingUid: string): Promise<BookingListItem> {
  const { bookings } = await caller.viewer.bookings.get({
    filters: { bookingUid, statuses: [...BOOKING_STATUSES] },
    limit: 1,
    offset: 0,
  });
  const booking = bookings.find((candidate) => candidate.uid === bookingUid);
  if (!booking) throw ErrorWithCode.Factory.NotFound(`Booking ${bookingUid} not found`);
  return booking;
}

export function registerCalendarTools(server: McpServer, context: McpContext): void {
  const { caller, user } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "whoami",
      title: "Current user",
      description:
        "Returns the signed-in Cal user: name, username, email, time zone and locale. Use the time zone to read and write booking times.",
      scope: AccessScope.READ_PROFILE,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => ({
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      timeZone: user.timeZone,
      locale: user.locale,
      profileUrl: user.username ? `${WEBAPP_URL}/${user.username}` : null,
    })
  );

  registerScopedTool(
    server,
    context,
    {
      name: "list_event_types",
      title: "List event types",
      description:
        "Lists the user's event types and those of their teams, with duration in minutes and the public booking link. Use an event type id to find free slots or to book.",
      scope: AccessScope.READ_BOOKING,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const eventTypes = await caller.viewer.eventTypes.listWithTeam();
      return eventTypes.map((eventType) => ({
        id: eventType.id,
        title: eventType.title,
        slug: eventType.slug,
        team: eventType.team,
        bookingUrl:
          !eventType.team && eventType.username
            ? `${WEBAPP_URL}/${eventType.username}/${eventType.slug}`
            : null,
      }));
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "list_bookings",
      title: "List bookings",
      description:
        "Lists bookings the user hosts or attends. Filter by status, a date range (ISO 8601) or an attendee email. Pages with limit and offset.",
      scope: AccessScope.READ_BOOKING,
      inputSchema: {
        status: z.enum(BOOKING_STATUSES).default("upcoming"),
        afterStartDate: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only bookings starting after"),
        beforeEndDate: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only bookings ending before"),
        attendeeEmail: z.string().email().optional(),
        limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
        offset: z.number().int().min(0).default(0),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      const result = await caller.viewer.bookings.get({
        filters: {
          status: input.status,
          afterStartDate: input.afterStartDate,
          beforeEndDate: input.beforeEndDate,
          attendeeEmail: input.attendeeEmail,
        },
        limit: input.limit,
        offset: input.offset,
      });
      const nextOffset = input.offset + input.limit;
      return {
        bookings: result.bookings.map(toBookingSummary),
        totalCount: result.totalCount,
        nextOffset: nextOffset < result.totalCount ? nextOffset : null,
      };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "get_booking",
      title: "Get a booking",
      description:
        "Returns one booking by its uid, with the attendees, the answers they gave when booking, the location and its status.",
      scope: AccessScope.READ_BOOKING,
      inputSchema: { bookingUid: z.string().min(1).max(128) },
      annotations: { readOnlyHint: true },
    },
    async ({ bookingUid }) => toBookingDetails(await findBookingByUid(caller, bookingUid))
  );

  registerScopedTool(
    server,
    context,
    {
      name: "get_available_slots",
      title: "Find free slots",
      description: `Returns the free start times of an event type between two dates (at most ${MAX_SLOT_RANGE_DAYS} days apart), grouped by day in the given time zone.`,
      scope: AccessScope.READ_BOOKING,
      inputSchema: {
        eventTypeId: z.number().int().positive(),
        startTime: z.string().datetime({ offset: true }),
        endTime: z.string().datetime({ offset: true }),
        timeZone: z.string().optional().describe("IANA time zone, defaults to the user's"),
        duration: z.number().int().positive().optional().describe("Minutes, for event types with several"),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      const rangeMs = new Date(input.endTime).getTime() - new Date(input.startTime).getTime();
      if (rangeMs <= 0 || rangeMs > MAX_SLOT_RANGE_DAYS * 24 * 60 * 60 * 1000) {
        throw ErrorWithCode.Factory.BadRequest(
          `endTime must be after startTime and at most ${MAX_SLOT_RANGE_DAYS} days later`
        );
      }
      const eventTypes = await caller.viewer.eventTypes.listWithTeam();
      const eventType = eventTypes.find((candidate) => candidate.id === input.eventTypeId);
      const timeZone = input.timeZone ?? user.timeZone;
      const schedule = await caller.viewer.slots.getSchedule({
        eventTypeId: input.eventTypeId,
        startTime: input.startTime,
        endTime: input.endTime,
        timeZone,
        duration: input.duration?.toString(),
        isTeamEvent: Boolean(eventType?.team),
      });
      return {
        timeZone,
        slots: Object.fromEntries(
          Object.entries(schedule.slots).map(([day, slots]) => [day, slots.map((slot) => slot.time)])
        ),
      };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "list_availability_schedules",
      title: "List availability schedules",
      description:
        "Lists the user's availability schedules: working hours per weekday (0 is Sunday), date overrides and the time zone of each.",
      scope: AccessScope.READ_BOOKING,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { schedules } = await caller.viewer.availability.list();
      return schedules.map((schedule) => ({
        id: schedule.id,
        name: schedule.name,
        timeZone: schedule.timeZone,
        isDefault: schedule.isDefault,
        availability: schedule.availability.map((slot) => ({
          days: slot.days,
          date: slot.date ? slot.date.toISOString().slice(0, 10) : null,
          startTime: toTimeOfDay(slot.startTime),
          endTime: toTimeOfDay(slot.endTime),
        })),
      }));
    }
  );
}
