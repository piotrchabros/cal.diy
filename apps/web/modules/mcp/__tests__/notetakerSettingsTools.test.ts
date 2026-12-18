import { describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller } from "./mcpTestClient";

const autoJoinSettings = {
  available: true,
  teamOptions: [{ teamId: 3, name: "Sales", isOrganization: false }],
  calendars: [
    {
      selectedCalendarId: "sc-1",
      integration: "google_calendar",
      externalId: "ada@example.com",
      enabled: false,
      sharingTeamId: null,
      supported: true,
      lastPollFailed: false,
    },
  ],
};

function notetakerCaller(settings: unknown = autoJoinSettings) {
  const notetaker = {
    getEventTypeDefault: vi
      .fn()
      .mockResolvedValue({ enabledByDefault: false, available: true, unavailableReason: null }),
    setEventTypeDefault: vi
      .fn()
      .mockResolvedValue({ enabledByDefault: true, available: true, unavailableReason: null }),
    listCalendarAutoJoin: vi.fn().mockResolvedValue(settings),
    setCalendarAutoJoin: vi.fn().mockResolvedValue(undefined),
  };
  return { caller: fakeCaller({ notetaker }), notetaker };
}

describe("notetaker settings MCP tools", () => {
  it("offers only the reading tools without WRITE_NOTETAKER", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}), scopes: ["READ_NOTETAKER"] });

    const names = (await client.listTools()).tools.map((tool) => tool.name);

    expect(names).toContain("get_notetaker_event_type_default");
    expect(names).toContain("list_notetaker_calendar_auto_join");
    expect(names).not.toContain("set_notetaker_event_type_default");
    expect(names).not.toContain("set_notetaker_calendar_auto_join");
  });

  it("set_notetaker_event_type_default turns the default on for an event type", async () => {
    const { caller, notetaker } = notetakerCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_notetaker_event_type_default", {
      eventTypeId: 11,
      enabled: true,
    });

    expect(notetaker.setEventTypeDefault).toHaveBeenCalledWith({ eventTypeId: 11, enabledByDefault: true });
    expect(result.json()).toEqual({ enabledByDefault: true, available: true, unavailableReason: null });
  });

  it("list_notetaker_calendar_auto_join leaves out internal ids", async () => {
    const { caller } = notetakerCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "list_notetaker_calendar_auto_join");

    expect(result.json()).toEqual({
      available: true,
      teamOptions: [{ teamId: 3, name: "Sales", isOrganization: false }],
      calendars: [
        {
          integration: "google_calendar",
          externalId: "ada@example.com",
          enabled: false,
          sharingTeamId: null,
          supported: true,
          lastPollFailed: false,
        },
      ],
    });
  });

  it("set_notetaker_calendar_auto_join turns auto-join on for the whole calendar", async () => {
    const { caller, notetaker } = notetakerCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_notetaker_calendar_auto_join", {
      externalId: "ada@example.com",
      enabled: true,
      sharingTeamId: 3,
    });

    expect(notetaker.setCalendarAutoJoin).toHaveBeenCalledWith({
      selectedCalendarId: "sc-1",
      enabled: true,
      sharingTeamId: 3,
    });
    expect(result.json()).toEqual({
      externalId: "ada@example.com",
      integration: "google_calendar",
      enabled: true,
      sharingTeamId: 3,
    });
  });

  it("set_notetaker_calendar_auto_join asks to check the calendar for conflicts first", async () => {
    const { caller, notetaker } = notetakerCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_notetaker_calendar_auto_join", {
      externalId: "holidays@example.com",
      enabled: true,
    });

    expect(result).toEqual(
      expect.objectContaining({
        isError: true,
        text: "Calendar holidays@example.com is not checked for conflicts; turn that on with set_calendar_conflict_check first",
      })
    );
    expect(notetaker.setCalendarAutoJoin).not.toHaveBeenCalled();
  });

  it("set_notetaker_calendar_auto_join says when auto-join is not available", async () => {
    const { caller, notetaker } = notetakerCaller({ available: false, teamOptions: [], calendars: [] });
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_notetaker_calendar_auto_join", {
      externalId: "ada@example.com",
      enabled: true,
    });

    expect(result).toEqual(
      expect.objectContaining({ isError: true, text: "Calendar auto-join is not available for this user" })
    );
    expect(notetaker.setCalendarAutoJoin).not.toHaveBeenCalled();
  });
});
