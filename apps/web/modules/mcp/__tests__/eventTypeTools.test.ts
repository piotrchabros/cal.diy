import { WEBAPP_URL } from "@calcom/lib/constants";
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller } from "./mcpTestClient";

const eventTypeDetails = {
  eventType: {
    id: 11,
    title: "Intro call",
    slug: "intro",
    description: "Say hello",
    length: 30,
    hidden: false,
    locations: [{ type: "integrations:google:meet" }],
    schedule: 4,
    minimumBookingNotice: 120,
    beforeEventBuffer: 0,
    afterEventBuffer: 10,
    slotInterval: null,
    requiresConfirmation: false,
    useEventLevelSelectedCalendars: false,
    userId: 7,
    team: null,
    users: [{ id: 7, username: "ada" }],
  },
  destinationCalendar: { integration: "google_calendar", externalId: "ada@example.com", id: 1 },
};

describe("event type MCP tools", () => {
  it("are offered only with the scopes they need", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}), scopes: ["READ_BOOKING"] });

    const names = (await client.listTools()).tools.map((tool) => tool.name);

    expect(names).toContain("get_event_type");
    expect(names).not.toContain("create_event_type");
    expect(names).not.toContain("delete_event_type");
  });

  it("get_event_type returns the settings and the booking link", async () => {
    const get = vi.fn().mockResolvedValue(eventTypeDetails);
    const client = await connectTestClient({ caller: fakeCaller({ eventTypes: { get } }) });

    const result = await callTool(client, "get_event_type", { eventTypeId: 11 });

    expect(get).toHaveBeenCalledWith({ id: 11 });
    expect(result.json()).toEqual(
      expect.objectContaining({
        id: 11,
        length: 30,
        scheduleId: 4,
        afterEventBuffer: 10,
        destinationCalendar: { integration: "google_calendar", externalId: "ada@example.com" },
        team: null,
        bookingUrl: `${WEBAPP_URL}/ada/intro`,
      })
    );
  });

  it("create_event_type slugifies the title and drops null settings the procedure does not take", async () => {
    const create = vi.fn().mockResolvedValue({
      eventType: { id: 12, title: "Strategy Session", slug: "strategy-session", length: 60 },
    });
    const client = await connectTestClient({ caller: fakeCaller({ eventTypesHeavy: { create } }) });

    const result = await callTool(client, "create_event_type", {
      title: "Strategy Session",
      length: 60,
      locations: [{ type: "integrations:daily" }],
      scheduleId: null,
      slotInterval: null,
    });

    expect(create).toHaveBeenCalledWith({
      title: "Strategy Session",
      slug: "strategy-session",
      length: 60,
      locations: [{ type: "integrations:daily" }],
      scheduleId: undefined,
      slotInterval: undefined,
    });
    expect(result.json()).toEqual({
      id: 12,
      title: "Strategy Session",
      slug: "strategy-session",
      length: 60,
      bookingUrl: `${WEBAPP_URL}/ada/strategy-session`,
    });
  });

  it("create_event_type refuses a duration outside one day", async () => {
    const create = vi.fn();
    const client = await connectTestClient({ caller: fakeCaller({ eventTypesHeavy: { create } }) });

    const result = await callTool(client, "create_event_type", { title: "Marathon", length: 2000 });

    expect(result.isError).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it("update_event_type sends only the changed fields and returns the event type as saved", async () => {
    const update = vi.fn().mockResolvedValue({});
    const get = vi.fn().mockResolvedValue(eventTypeDetails);
    const client = await connectTestClient({
      caller: fakeCaller({ eventTypesHeavy: { update }, eventTypes: { get } }),
    });

    const result = await callTool(client, "update_event_type", {
      eventTypeId: 11,
      slug: "Intro Call",
      scheduleId: 4,
      useEventLevelSelectedCalendars: true,
    });

    expect(update).toHaveBeenCalledWith({
      id: 11,
      slug: "intro-call",
      scheduleId: 4,
      useEventLevelSelectedCalendars: true,
    });
    expect(result.json()).toEqual(expect.objectContaining({ id: 11, scheduleId: 4 }));
  });

  it("delete_event_type reports the app's refusal", async () => {
    const del = vi
      .fn()
      .mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "Not your event type" }));
    const client = await connectTestClient({ caller: fakeCaller({ eventTypes: { delete: del } }) });

    const result = await callTool(client, "delete_event_type", { eventTypeId: 99 });

    expect(del).toHaveBeenCalledWith({ id: 99 });
    expect(result).toEqual(expect.objectContaining({ isError: true, text: "Not your event type" }));
  });

  it("delete_event_type is marked destructive", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const { tools } = await client.listTools();

    expect(tools.find((tool) => tool.name === "delete_event_type")?.annotations?.destructiveHint).toBe(true);
  });
});
