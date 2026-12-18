import { WEBAPP_URL } from "@calcom/lib/constants";
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller, TEST_USER } from "./mcpTestClient";

const booking = {
  uid: "booking-1",
  title: "Intro call",
  status: "ACCEPTED",
  startTime: new Date("2026-12-16T09:00:00Z"),
  endTime: new Date("2026-12-16T09:30:00Z"),
  location: "https://meet.google.com/abc-defg-hij",
  eventType: { id: 3, title: "Intro", slug: "intro" },
  user: { name: "Ada Lovelace", email: "ada@example.com" },
  attendees: [{ name: "Grace", email: "grace@example.com", timeZone: "UTC", noShow: false }],
  isRecorded: false,
  description: "Agenda",
  responses: { name: "Grace", email: "grace@example.com" },
  cancellationReason: null,
  rejectionReason: null,
  rescheduled: null,
  fromReschedule: null,
  recurringEventId: null,
  paid: false,
  createdAt: new Date("2026-12-01T00:00:00Z"),
};

describe("calendar MCP tools", () => {
  it("offers only the tools of the granted scopes", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}), scopes: ["READ_PROFILE"] });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(["whoami"]);
  });

  it("describes tool inputs as JSON Schema", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const { tools } = await client.listTools();
    const listBookings = tools.find((tool) => tool.name === "list_bookings");

    expect(listBookings?.inputSchema.properties).toHaveProperty("status");
    expect(listBookings?.annotations?.readOnlyHint).toBe(true);
  });

  it("whoami returns the signed-in user", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const result = await callTool(client, "whoami");

    expect(result.json()).toEqual(
      expect.objectContaining({ id: TEST_USER.id, email: TEST_USER.email, timeZone: "Europe/Warsaw" })
    );
  });

  it("list_bookings passes filters and pages to the bookings procedure", async () => {
    const get = vi.fn().mockResolvedValue({ bookings: [booking], totalCount: 45 });
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "list_bookings", { status: "past", limit: 20, offset: 20 });

    expect(get).toHaveBeenCalledWith({
      filters: {
        status: "past",
        afterStartDate: undefined,
        beforeEndDate: undefined,
        attendeeEmail: undefined,
      },
      limit: 20,
      offset: 20,
    });
    expect(result.json()).toEqual({
      bookings: [
        expect.objectContaining({
          uid: "booking-1",
          attendees: [{ name: "Grace", email: "grace@example.com", timeZone: "UTC", noShow: false }],
          url: `${WEBAPP_URL}/booking/booking-1`,
        }),
      ],
      totalCount: 45,
      nextOffset: 40,
    });
  });

  it("list_bookings refuses arguments outside the schema", async () => {
    const get = vi.fn();
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "list_bookings", { limit: 500 });

    expect(result.isError).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });

  it("get_booking searches every status for the uid", async () => {
    const get = vi.fn().mockResolvedValue({ bookings: [booking], totalCount: 1 });
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "get_booking", { bookingUid: "booking-1" });

    expect(get).toHaveBeenCalledWith({
      filters: {
        bookingUid: "booking-1",
        statuses: ["upcoming", "recurring", "past", "cancelled", "unconfirmed"],
      },
      limit: 1,
      offset: 0,
    });
    expect(result.json()).toEqual(expect.objectContaining({ uid: "booking-1", description: "Agenda" }));
  });

  it("get_booking reports a booking the user cannot see as not found", async () => {
    const get = vi.fn().mockResolvedValue({ bookings: [], totalCount: 0 });
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "get_booking", { bookingUid: "someone-elses" });

    expect(result).toEqual(
      expect.objectContaining({ isError: true, text: "Booking someone-elses not found" })
    );
  });

  it("passes the message of an expected error to the client", async () => {
    const get = vi.fn().mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "Not allowed" }));
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "list_bookings");

    expect(result).toEqual(expect.objectContaining({ isError: true, text: "Not allowed" }));
  });

  it("hides the details of an unexpected error", async () => {
    const get = vi.fn().mockRejectedValue(new Error("connection string postgres://secret"));
    const client = await connectTestClient({ caller: fakeCaller({ bookings: { get } }) });

    const result = await callTool(client, "list_bookings");

    expect(result).toEqual(
      expect.objectContaining({ isError: true, text: "list_bookings failed. Try again later." })
    );
  });

  it("get_available_slots asks for team slots of a team event type, in the user's time zone", async () => {
    const listWithTeam = vi
      .fn()
      .mockResolvedValue([
        { id: 5, title: "Team demo", slug: "demo", team: { id: 1, name: "Sales" }, username: null },
      ]);
    const getSchedule = vi.fn().mockResolvedValue({
      slots: { "2026-12-16": [{ time: "2026-12-16T09:00:00.000Z" }, { time: "2026-12-16T09:30:00.000Z" }] },
    });
    const client = await connectTestClient({
      caller: fakeCaller({ eventTypes: { listWithTeam }, slots: { getSchedule } }),
    });

    const result = await callTool(client, "get_available_slots", {
      eventTypeId: 5,
      startTime: "2026-12-16T00:00:00Z",
      endTime: "2026-12-17T00:00:00Z",
    });

    expect(getSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ eventTypeId: 5, timeZone: "Europe/Warsaw", isTeamEvent: true })
    );
    expect(result.json()).toEqual({
      timeZone: "Europe/Warsaw",
      slots: { "2026-12-16": ["2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z"] },
    });
  });

  it("get_available_slots refuses a range longer than two months", async () => {
    const getSchedule = vi.fn();
    const client = await connectTestClient({
      caller: fakeCaller({ eventTypes: { listWithTeam: vi.fn() }, slots: { getSchedule } }),
    });

    const result = await callTool(client, "get_available_slots", {
      eventTypeId: 5,
      startTime: "2026-01-01T00:00:00Z",
      endTime: "2026-06-01T00:00:00Z",
    });

    expect(result.isError).toBe(true);
    expect(getSchedule).not.toHaveBeenCalled();
  });

  it("list_event_types links personal event types to their booking page", async () => {
    const listWithTeam = vi.fn().mockResolvedValue([
      { id: 3, title: "Intro", slug: "intro", team: null, username: "ada" },
      { id: 5, title: "Team demo", slug: "demo", team: { id: 1, name: "Sales" }, username: null },
    ]);
    const client = await connectTestClient({ caller: fakeCaller({ eventTypes: { listWithTeam } }) });

    const result = await callTool(client, "list_event_types");

    expect(result.json()).toEqual([
      { id: 3, title: "Intro", slug: "intro", team: null, bookingUrl: `${WEBAPP_URL}/ada/intro` },
      { id: 5, title: "Team demo", slug: "demo", team: { id: 1, name: "Sales" }, bookingUrl: null },
    ]);
  });

  it("list_availability_schedules gives weekly hours and date overrides as times of day", async () => {
    const list = vi.fn().mockResolvedValue({
      schedules: [
        {
          id: 1,
          name: "Working hours",
          timeZone: "Europe/Warsaw",
          isDefault: true,
          availability: [
            {
              days: [1, 2, 3, 4, 5],
              date: null,
              startTime: new Date("1970-01-01T09:00:00Z"),
              endTime: new Date("1970-01-01T17:00:00Z"),
            },
            {
              days: [],
              date: new Date("2026-12-24T00:00:00Z"),
              startTime: new Date("1970-01-01T00:00:00Z"),
              endTime: new Date("1970-01-01T00:00:00Z"),
            },
          ],
        },
      ],
    });
    const client = await connectTestClient({ caller: fakeCaller({ availability: { list } }) });

    const result = await callTool(client, "list_availability_schedules");

    expect(result.json()).toEqual([
      {
        id: 1,
        name: "Working hours",
        timeZone: "Europe/Warsaw",
        isDefault: true,
        weeklyHours: [{ days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00" }],
        dateOverrides: [{ date: "2026-12-24", ranges: [] }],
      },
    ]);
  });
});
