import { describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller } from "./mcpTestClient";

function setupCaller() {
  const procedures = {
    eventTypes: {
      listWithTeam: vi.fn().mockResolvedValue([
        { id: 11, title: "Intro call", slug: "intro", team: null },
        { id: 12, title: "Team demo", slug: "demo", team: { id: 3, name: "Sales" } },
      ]),
      get: vi.fn().mockResolvedValue({
        eventType: {
          length: 30,
          locations: [{ type: "integrations:google:meet" }],
          schedule: 4,
          useEventLevelSelectedCalendars: false,
        },
        destinationCalendar: { externalId: "ada@example.com" },
      }),
    },
    availability: {
      list: vi.fn().mockResolvedValue({
        schedules: [
          { id: 4, name: "Working hours", isDefault: true, timeZone: "Europe/Warsaw", availability: [] },
        ],
      }),
    },
    calendars: {
      connectedCalendars: vi.fn().mockResolvedValue({
        connectedCalendars: [
          {
            integration: { title: "Google Calendar", slug: "google-calendar" },
            primary: { email: "ada@example.com" },
            calendars: [{ isSelected: true }, { isSelected: false }],
          },
        ],
        destinationCalendar: null,
      }),
    },
    notetaker: {
      getEventTypeDefault: vi
        .fn()
        .mockResolvedValue({ enabledByDefault: true, available: true, unavailableReason: null }),
      listCalendarAutoJoin: vi.fn().mockResolvedValue({
        available: true,
        teamOptions: [],
        calendars: [
          { externalId: "ada@example.com", enabled: true },
          { externalId: "other@example.com", enabled: false },
        ],
      }),
    },
  };
  return { caller: fakeCaller(procedures), procedures };
}

describe("onboarding", () => {
  it("get_setup_status summarises event types, schedules, calendars and the notetaker", async () => {
    const { caller, procedures } = setupCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "get_setup_status");

    expect(procedures.eventTypes.get).toHaveBeenCalledTimes(1);
    expect(result.json()).toEqual({
      eventTypes: [
        {
          id: 11,
          title: "Intro call",
          slug: "intro",
          length: 30,
          locations: ["integrations:google:meet"],
          scheduleId: 4,
          useEventLevelSelectedCalendars: false,
          destinationCalendar: "ada@example.com",
          notetakerEnabledByDefault: true,
          notetakerUnavailableReason: null,
        },
      ],
      moreEventTypes: 0,
      teamEventTypes: 1,
      availabilitySchedules: [{ id: 4, name: "Working hours", isDefault: true, timeZone: "Europe/Warsaw" }],
      calendarAccounts: [
        { app: "Google Calendar", account: "ada@example.com", error: null, calendarsCheckedForConflicts: 1 },
      ],
      notetakerCalendarAutoJoin: { available: true, enabledFor: ["ada@example.com"] },
      missingPermissions: [],
    });
  });

  it("get_setup_status skips what the connection may not read and names the missing permissions", async () => {
    const { caller, procedures } = setupCaller();
    const client = await connectTestClient({ caller, scopes: ["READ_PROFILE", "READ_BOOKING"] });

    const result = await callTool(client, "get_setup_status");

    expect(procedures.calendars.connectedCalendars).not.toHaveBeenCalled();
    expect(procedures.notetaker.listCalendarAutoJoin).not.toHaveBeenCalled();
    expect(result.json()).toEqual(
      expect.objectContaining({
        calendarAccounts: null,
        notetakerCalendarAutoJoin: null,
        missingPermissions: [
          "WRITE_EVENT_TYPE",
          "WRITE_AVAILABILITY",
          "READ_CALENDAR",
          "WRITE_CALENDAR",
          "READ_NOTETAKER",
          "WRITE_NOTETAKER",
        ],
      })
    );
  });

  it("offers the onboarding prompt", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const { prompts } = await client.listPrompts();

    expect(prompts.map((prompt) => prompt.name)).toEqual(["onboarding"]);
  });

  it("the onboarding prompt sets up calendars and availability after each event type, then the notetaker", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const prompt = await client.getPrompt({ name: "onboarding" });
    const content = prompt.messages[0].content;
    const text = content.type === "text" ? content.text : "";

    const order = [
      "create_event_type",
      "list_connected_calendars",
      "create_availability_schedule",
      "set up another event type",
      "set_notetaker_event_type_default",
      "set_notetaker_calendar_auto_join",
    ].map((step) => text.indexOf(step));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toContain("every meeting with a video link in a whole calendar");
    expect(text).not.toContain("lacks permissions");
  });

  it("the onboarding prompt asks to reconnect when the connection lacks setup permissions", async () => {
    const client = await connectTestClient({
      caller: fakeCaller({}),
      scopes: ["READ_PROFILE", "READ_BOOKING"],
    });

    const prompt = await client.getPrompt({ name: "onboarding" });
    const content = prompt.messages[0].content;

    expect(content.type === "text" ? content.text : "").toContain(
      "lacks permissions the setup needs (WRITE_EVENT_TYPE, WRITE_AVAILABILITY"
    );
  });
});
