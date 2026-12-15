import { WEBAPP_URL } from "@calcom/lib/constants";
import { HttpError } from "@calcom/lib/http-error";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller, TEST_USER } from "./mcpTestClient";

const createBooking = vi.fn();
const rescheduleBooking = vi.fn();
const handleCancelBooking = vi.fn();

vi.mock("@calcom/features/bookings/di/RegularBookingService.container", () => ({
  getRegularBookingService: () => ({ createBooking, rescheduleBooking }),
}));

vi.mock("@calcom/features/bookings/lib/handleCancelBooking", () => ({
  default: (...args: unknown[]) => handleCancelBooking(...args),
}));

const booking = {
  id: 42,
  uid: "booking-1",
  title: "Intro call",
  status: "ACCEPTED",
  startTime: new Date("2026-12-16T09:00:00Z"),
  endTime: new Date("2026-12-16T09:30:00Z"),
  location: null,
  eventType: { id: 3, title: "Intro", slug: "intro" },
  user: { name: "Ada Lovelace", email: "ada@example.com" },
  attendees: [{ name: "Grace", email: "grace@example.com", timeZone: "America/New_York", noShow: false }],
  isRecorded: false,
  responses: { name: "Grace", email: "grace@example.com", notes: "Agenda" },
};

const createdBooking = {
  uid: "new-uid",
  title: "Intro between Ada and Grace",
  status: "ACCEPTED",
  startTime: new Date("2026-12-17T10:00:00Z"),
  endTime: new Date("2026-12-17T10:30:00Z"),
};

const expectedMeta = { userId: TEST_USER.id, userUuid: TEST_USER.uuid, hostname: new URL(WEBAPP_URL).host };

function bookingsCaller(extra: Record<string, unknown> = {}) {
  const get = vi.fn().mockResolvedValue({ bookings: [booking] });
  const listWithTeam = vi.fn().mockResolvedValue([{ id: 3, title: "Intro", slug: "intro", team: null }]);
  return fakeCaller({ bookings: { get, ...extra }, eventTypes: { listWithTeam } });
}

describe("booking write MCP tools", () => {
  beforeEach(() => {
    createBooking.mockReset();
    rescheduleBooking.mockReset();
    handleCancelBooking.mockReset();
  });

  it("are not offered without the write scope", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}), scopes: ["READ_BOOKING"] });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).not.toContain("create_booking");
    expect(tools.map((tool) => tool.name)).not.toContain("cancel_booking");
  });

  it("create_booking books the user's event type for the attendee", async () => {
    createBooking.mockResolvedValue(createdBooking);
    const client = await connectTestClient({ caller: bookingsCaller() });

    const result = await callTool(client, "create_booking", {
      eventTypeId: 3,
      start: "2026-12-17T10:00:00Z",
      attendeeName: "Grace",
      attendeeEmail: "grace@example.com",
      location: { type: "integrations:google:meet" },
    });

    expect(createBooking).toHaveBeenCalledWith({
      bookingData: {
        eventTypeId: 3,
        start: "2026-12-17T10:00:00Z",
        timeZone: TEST_USER.timeZone,
        language: "en",
        metadata: {},
        responses: {
          name: "Grace",
          email: "grace@example.com",
          notes: undefined,
          guests: undefined,
          location: { value: "integrations:google:meet", optionValue: "" },
        },
        creationSource: "WEBAPP",
      },
      bookingMeta: expectedMeta,
    });
    expect(result.json()).toEqual(
      expect.objectContaining({ uid: "new-uid", url: `${WEBAPP_URL}/booking/new-uid` })
    );
  });

  it("create_booking refuses an event type that is not the user's", async () => {
    const client = await connectTestClient({ caller: bookingsCaller() });

    const result = await callTool(client, "create_booking", {
      eventTypeId: 99,
      start: "2026-12-17T10:00:00Z",
      attendeeName: "Grace",
      attendeeEmail: "grace@example.com",
    });

    expect(result.isError).toBe(true);
    expect(result.text).toBe("Event type 99 not found");
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("reschedule_booking keeps the event type and the attendee's answers", async () => {
    rescheduleBooking.mockResolvedValue(createdBooking);
    const client = await connectTestClient({ caller: bookingsCaller() });

    await callTool(client, "reschedule_booking", {
      bookingUid: "booking-1",
      start: "2026-12-17T10:00:00Z",
      reason: "Clash",
    });

    expect(rescheduleBooking).toHaveBeenCalledWith({
      bookingData: expect.objectContaining({
        eventTypeId: 3,
        start: "2026-12-17T10:00:00Z",
        timeZone: "America/New_York",
        rescheduleUid: "booking-1",
        rescheduledBy: TEST_USER.email,
        responses: { name: "Grace", email: "grace@example.com", notes: "Agenda", rescheduleReason: "Clash" },
      }),
      bookingMeta: expectedMeta,
    });
  });

  it("cancel_booking cancels as the user after finding the booking in their list", async () => {
    handleCancelBooking.mockResolvedValue({ success: true, message: "Booking successfully cancelled." });
    const client = await connectTestClient({ caller: bookingsCaller() });

    const result = await callTool(client, "cancel_booking", { bookingUid: "booking-1", reason: "Ill" });

    expect(handleCancelBooking).toHaveBeenCalledWith({
      bookingData: { uid: "booking-1", cancellationReason: "Ill", cancelledBy: TEST_USER.email },
      userId: TEST_USER.id,
      userUuid: TEST_USER.uuid,
    });
    expect(result.json()).toEqual({
      success: true,
      message: "Booking successfully cancelled.",
      bookingUid: "booking-1",
    });
  });

  it("cancel_booking refuses a booking the user cannot see", async () => {
    const get = vi.fn().mockResolvedValue({ bookings: [] });
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "cancel_booking", { bookingUid: "someone-elses" });

    expect(result.isError).toBe(true);
    expect(handleCancelBooking).not.toHaveBeenCalled();
  });

  it("cancel_booking reports the handler's reason for refusing", async () => {
    handleCancelBooking.mockRejectedValue(
      new HttpError({ statusCode: 400, message: "Cancellation reason is required" })
    );
    const client = await connectTestClient({ caller: bookingsCaller() });

    const result = await callTool(client, "cancel_booking", { bookingUid: "booking-1" });

    expect(result.isError).toBe(true);
    expect(result.text).toBe("Cancellation reason is required");
  });

  it("confirm_booking passes the booking id and the decision", async () => {
    const confirm = vi.fn().mockResolvedValue({ message: "Booking rejected", status: "REJECTED" });
    const client = await connectTestClient({ caller: bookingsCaller({ confirm }) });

    const result = await callTool(client, "confirm_booking", {
      bookingUid: "booking-1",
      accept: false,
      reason: "Fully booked",
    });

    expect(confirm).toHaveBeenCalledWith({
      bookingId: 42,
      confirmed: false,
      reason: "Fully booked",
      emailsEnabled: true,
    });
    expect(result.json()).toEqual({
      bookingUid: "booking-1",
      status: "REJECTED",
      message: "Booking rejected",
    });
  });

  it("add_booking_guests invites guests by booking id", async () => {
    const addGuests = vi.fn().mockResolvedValue({ message: "Guests added" });
    const client = await connectTestClient({ caller: bookingsCaller({ addGuests }) });

    await callTool(client, "add_booking_guests", {
      bookingUid: "booking-1",
      guests: [{ email: "linus@example.com" }],
    });

    expect(addGuests).toHaveBeenCalledWith({ bookingId: 42, guests: [{ email: "linus@example.com" }] });
  });

  it("request_reschedule passes the reason", async () => {
    const requestReschedule = vi.fn().mockResolvedValue(undefined);
    const client = await connectTestClient({ caller: bookingsCaller({ requestReschedule }) });

    const result = await callTool(client, "request_reschedule", {
      bookingUid: "booking-1",
      reason: "Travel",
    });

    expect(requestReschedule).toHaveBeenCalledWith({ bookingUid: "booking-1", rescheduleReason: "Travel" });
    expect(result.json()).toEqual({ success: true, bookingUid: "booking-1" });
  });
});
