import type { CreateRegularBookingData } from "@calcom/features/bookings/lib/dto/types";
import { WEBAPP_URL } from "@calcom/lib/constants";
import { ErrorWithCode } from "@calcom/lib/errors";
import { AccessScope, CreationSource } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext, McpUser } from "../context/createMcpContext";
import { findBookingByUid } from "./calendarTools";
import { registerScopedTool } from "./registerScopedTool";

const MAX_GUESTS = 10;

const bookingUidSchema = z.string().min(1).max(128).describe("The booking's uid, from list_bookings");
const isoDateTimeSchema = z.string().datetime({ offset: true });

// The booking form's answers; the event type's own booking questions decide which are required.
type BookingResponses = {
  name: string;
  email: string;
  notes?: string;
  guests?: string[];
  location?: { value: string; optionValue: string };
  rescheduleReason?: string;
};

type BookingDataWithResponses = CreateRegularBookingData & { responses: Record<string, unknown> };

type CreatedBooking = {
  uid?: string;
  status?: string;
  startTime?: Date | string | null;
  endTime?: Date | string | null;
  title?: string;
};

function bookingMeta(user: McpUser) {
  return {
    userId: user.id,
    userUuid: user.uuid,
    hostname: new URL(WEBAPP_URL).host,
  };
}

function toCreatedBooking(booking: CreatedBooking) {
  return {
    uid: booking.uid,
    title: booking.title,
    status: booking.status,
    startTime: booking.startTime,
    endTime: booking.endTime,
    url: booking.uid ? `${WEBAPP_URL}/booking/${booking.uid}` : null,
  };
}

// Responses are stored as JSON; only an object of answers can be carried over to the new booking.
function toResponseRecord(responses: unknown): Record<string, unknown> {
  if (responses && typeof responses === "object" && !Array.isArray(responses)) {
    return { ...(responses as Record<string, unknown>) };
  }
  return {};
}

async function getRegularBookingService() {
  const { getRegularBookingService: getService } = await import(
    "@calcom/features/bookings/di/RegularBookingService.container"
  );
  return getService();
}

export function registerBookingWriteTools(server: McpServer, context: McpContext): void {
  const { caller, user } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "create_booking",
      title: "Create a booking",
      description:
        "Books a meeting on one of the user's event types (from list_event_types) for an attendee, at a free slot from get_available_slots. The attendee gets a confirmation email, so confirm the time, attendee and event type with the user before calling.",
      scope: AccessScope.WRITE_BOOKING,
      inputSchema: {
        eventTypeId: z.number().int().positive(),
        start: isoDateTimeSchema.describe("Slot start, ISO 8601"),
        attendeeName: z.string().trim().min(1).max(200),
        attendeeEmail: z.string().trim().email().max(320),
        attendeeTimeZone: z
          .string()
          .max(100)
          .optional()
          .describe("IANA time zone of the attendee; defaults to the user's"),
        notes: z.string().max(5000).optional().describe("Additional notes shown in the booking"),
        guests: z.array(z.string().trim().email()).max(MAX_GUESTS).optional(),
        location: z
          .object({
            type: z.string().min(1).describe("Location type, e.g. integrations:google:meet or inPerson"),
            value: z.string().optional().describe("Address, phone number or link, when the type needs one"),
          })
          .optional()
          .describe("Only for event types offering several locations"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (input) => {
      const eventTypes = await caller.viewer.eventTypes.listWithTeam();
      // Booking other people's event types belongs on their public page, not in the user's assistant.
      if (!eventTypes.some((eventType) => eventType.id === input.eventTypeId)) {
        throw ErrorWithCode.Factory.NotFound(`Event type ${input.eventTypeId} not found`);
      }

      const responses: BookingResponses = {
        name: input.attendeeName,
        email: input.attendeeEmail,
        notes: input.notes,
        guests: input.guests,
        location: input.location
          ? { value: input.location.type, optionValue: input.location.value ?? "" }
          : undefined,
      };
      const bookingData: BookingDataWithResponses = {
        eventTypeId: input.eventTypeId,
        start: input.start,
        timeZone: input.attendeeTimeZone ?? user.timeZone,
        language: user.locale,
        metadata: {},
        responses,
        // The MCP server is part of the web app; CreationSource has no value of its own for it.
        creationSource: CreationSource.WEBAPP,
      };

      const service = await getRegularBookingService();
      const booking = await service.createBooking({ bookingData, bookingMeta: bookingMeta(user) });
      return toCreatedBooking(booking);
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "reschedule_booking",
      title: "Reschedule a booking",
      description:
        "Moves a booking to a new start time, free according to get_available_slots, keeping its event type and attendees. Everyone is emailed, so confirm the new time with the user before calling. Returns the new booking; the old uid stops being valid.",
      scope: AccessScope.WRITE_BOOKING,
      inputSchema: {
        bookingUid: bookingUidSchema,
        start: isoDateTimeSchema.describe("New start, ISO 8601"),
        reason: z.string().max(1000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ bookingUid, start, reason }) => {
      const booking = await findBookingByUid(caller, bookingUid);
      const eventTypeId = booking.eventType?.id;
      if (!eventTypeId) {
        throw ErrorWithCode.Factory.BadRequest(`Booking ${bookingUid} has no event type and cannot be moved`);
      }
      const attendee = booking.attendees[0];
      const responses = {
        name: attendee?.name ?? "",
        email: attendee?.email ?? "",
        ...toResponseRecord(booking.responses),
        rescheduleReason: reason,
      };
      const bookingData: BookingDataWithResponses = {
        eventTypeId,
        start,
        timeZone: attendee?.timeZone ?? user.timeZone,
        language: user.locale,
        metadata: {},
        responses,
        rescheduleUid: bookingUid,
        rescheduledBy: user.email,
        creationSource: CreationSource.WEBAPP,
      };

      const service = await getRegularBookingService();
      const rescheduled = await service.rescheduleBooking({ bookingData, bookingMeta: bookingMeta(user) });
      return toCreatedBooking(rescheduled);
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "cancel_booking",
      title: "Cancel a booking",
      description:
        "Cancels an upcoming booking the user hosts or attends. Everyone is emailed and this cannot be undone, so confirm with the user before calling. Some event types require a reason.",
      scope: AccessScope.WRITE_BOOKING,
      inputSchema: {
        bookingUid: bookingUidSchema,
        reason: z.string().max(1000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ bookingUid, reason }) => {
      // The cancel handler trusts whoever knows the uid (attendees cancel from an emailed link), so
      // the user must first be shown to see the booking through their own bookings list.
      await findBookingByUid(caller, bookingUid);
      const { default: handleCancelBooking } = await import(
        "@calcom/features/bookings/lib/handleCancelBooking"
      );
      const result = await handleCancelBooking({
        bookingData: { uid: bookingUid, cancellationReason: reason, cancelledBy: user.email },
        userId: user.id,
        userUuid: user.uuid,
      });
      return { success: result.success, message: result.message, bookingUid };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "request_reschedule",
      title: "Ask the attendee to reschedule",
      description:
        "Cancels a booking the user hosts and emails the attendee a link to pick a new time. Confirm with the user before calling.",
      scope: AccessScope.WRITE_BOOKING,
      inputSchema: {
        bookingUid: bookingUidSchema,
        reason: z.string().max(1000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ bookingUid, reason }) => {
      await caller.viewer.bookings.requestReschedule({ bookingUid, rescheduleReason: reason });
      return { success: true, bookingUid };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "confirm_booking",
      title: "Accept or reject a booking",
      description:
        "Accepts or rejects a booking that waits for the user's confirmation (status unconfirmed in list_bookings). A rejection can carry a reason, which the attendee sees.",
      scope: AccessScope.WRITE_BOOKING,
      inputSchema: {
        bookingUid: bookingUidSchema,
        accept: z.boolean(),
        reason: z.string().max(1000).optional().describe("Reason for a rejection"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ bookingUid, accept, reason }) => {
      const booking = await findBookingByUid(caller, bookingUid);
      const result = await caller.viewer.bookings.confirm({
        bookingId: booking.id,
        confirmed: accept,
        reason,
        emailsEnabled: true,
      });
      return { bookingUid, status: result?.status ?? null, message: result?.message ?? null };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "add_booking_guests",
      title: "Add guests to a booking",
      description: "Invites more people to an upcoming booking. Each guest is emailed an invitation.",
      scope: AccessScope.WRITE_BOOKING,
      inputSchema: {
        bookingUid: bookingUidSchema,
        guests: z
          .array(z.object({ email: z.string().trim().email(), name: z.string().max(200).optional() }))
          .min(1)
          .max(MAX_GUESTS),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ bookingUid, guests }) => {
      const booking = await findBookingByUid(caller, bookingUid);
      await caller.viewer.bookings.addGuests({ bookingId: booking.id, guests });
      return { success: true, bookingUid, added: guests.map((guest) => guest.email) };
    }
  );
}
