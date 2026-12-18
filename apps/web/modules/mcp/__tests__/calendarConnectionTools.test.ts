import { WEBAPP_URL } from "@calcom/lib/constants";
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller, TEST_USER } from "./mcpTestClient";

const repository = vi.hoisted(() => ({ upsert: vi.fn(), delete: vi.fn() }));
vi.mock("@calcom/features/selectedCalendar/repositories/SelectedCalendarRepository", () => ({
  SelectedCalendarRepository: repository,
}));

const workCalendar = {
  externalId: "ada@example.com",
  integration: "google_calendar",
  name: "Ada (work)",
  primary: true,
  readOnly: false,
  isSelected: true,
  credentialId: 21,
  delegationCredentialId: null,
};
const holidays = {
  ...workCalendar,
  externalId: "pl.polish#holiday@group.v.calendar.google.com",
  name: "Holidays in Poland",
  primary: null,
  readOnly: true,
  isSelected: false,
};

const connectedCalendarsResult = {
  connectedCalendars: [
    {
      credentialId: 21,
      integration: { title: "Google Calendar", slug: "google-calendar" },
      primary: { email: "ada@example.com" },
      calendars: [workCalendar, holidays],
    },
    {
      credentialId: 22,
      integration: { title: "Outlook Calendar", slug: "office365-calendar" },
      error: { message: "Token expired" },
    },
  ],
  destinationCalendar: { integration: "google_calendar", externalId: "ada@example.com", name: "Ada (work)" },
};

function calendarCaller() {
  const connectedCalendars = vi.fn().mockResolvedValue(connectedCalendarsResult);
  const setDestinationCalendar = vi.fn().mockResolvedValue(undefined);
  const get = vi.fn().mockResolvedValue({});
  const integrations = vi.fn().mockResolvedValue({
    items: [
      { name: "Google Calendar", slug: "google-calendar", userCredentialIds: [21] },
      { name: "Outlook Calendar", slug: "office365-calendar", userCredentialIds: [] },
    ],
  });
  const caller = fakeCaller({
    calendars: { connectedCalendars, setDestinationCalendar },
    eventTypes: { get },
    apps: { integrations },
  });
  return { caller, connectedCalendars, setDestinationCalendar, get, integrations };
}

describe("calendar connection MCP tools", () => {
  beforeEach(() => {
    repository.upsert.mockReset();
    repository.delete.mockReset();
  });

  it("are offered only with the calendar scopes", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}), scopes: ["READ_CALENDAR"] });

    const names = (await client.listTools()).tools.map((tool) => tool.name);

    expect(names).toEqual(["list_connected_calendars", "get_calendar_connect_links"]);
  });

  it("list_connected_calendars shows accounts, their calendars and where bookings go", async () => {
    const { caller, connectedCalendars } = calendarCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "list_connected_calendars");

    expect(connectedCalendars).toHaveBeenCalledWith({ eventTypeId: null });
    expect(result.json()).toEqual({
      connections: [
        {
          credentialId: 21,
          app: "Google Calendar",
          account: "ada@example.com",
          error: null,
          calendars: [
            {
              externalId: "ada@example.com",
              integration: "google_calendar",
              name: "Ada (work)",
              primary: true,
              readOnly: false,
              checkedForConflicts: true,
            },
            expect.objectContaining({
              name: "Holidays in Poland",
              readOnly: true,
              checkedForConflicts: false,
            }),
          ],
        },
        {
          credentialId: 22,
          app: "Outlook Calendar",
          account: null,
          error: "Token expired",
          calendars: [],
        },
      ],
      destinationCalendar: {
        integration: "google_calendar",
        externalId: "ada@example.com",
        name: "Ada (work)",
      },
    });
  });

  it("get_calendar_connect_links points to each calendar app's page", async () => {
    const { caller, integrations } = calendarCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "get_calendar_connect_links");

    expect(integrations).toHaveBeenCalledWith({ variant: "calendar", onlyInstalled: false });
    expect(result.json()).toEqual([
      {
        app: "Google Calendar",
        slug: "google-calendar",
        connectedAccounts: 1,
        connectUrl: `${WEBAPP_URL}/apps/google-calendar`,
      },
      {
        app: "Outlook Calendar",
        slug: "office365-calendar",
        connectedAccounts: 0,
        connectUrl: `${WEBAPP_URL}/apps/office365-calendar`,
      },
    ]);
  });

  it("set_calendar_conflict_check selects a calendar with the credential it was listed under", async () => {
    const { caller } = calendarCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_calendar_conflict_check", {
      externalId: holidays.externalId,
      enabled: true,
    });

    expect(repository.upsert).toHaveBeenCalledWith({
      userId: TEST_USER.id,
      integration: "google_calendar",
      externalId: holidays.externalId,
      credentialId: 21,
      delegationCredentialId: null,
      eventTypeId: null,
    });
    expect(result.json()).toEqual({
      externalId: holidays.externalId,
      checkedForConflicts: true,
      eventTypeId: null,
    });
  });

  it("set_calendar_conflict_check removes a selected calendar of an event type the user can edit", async () => {
    const { caller, get, connectedCalendars } = calendarCaller();
    const client = await connectTestClient({ caller });

    await callTool(client, "set_calendar_conflict_check", {
      externalId: workCalendar.externalId,
      enabled: false,
      eventTypeId: 11,
    });

    expect(get).toHaveBeenCalledWith({ id: 11 });
    expect(connectedCalendars).toHaveBeenCalledWith({ eventTypeId: 11 });
    expect(repository.delete).toHaveBeenCalledWith({
      where: {
        userId: TEST_USER.id,
        integration: "google_calendar",
        externalId: "ada@example.com",
        eventTypeId: 11,
      },
    });
  });

  it("set_calendar_conflict_check changes nothing for an event type the user cannot edit", async () => {
    const { caller } = calendarCaller();
    caller.viewer.eventTypes.get = vi
      .fn()
      .mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "Not your event type" }));
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_calendar_conflict_check", {
      externalId: holidays.externalId,
      enabled: true,
      eventTypeId: 99,
    });

    expect(result).toEqual(expect.objectContaining({ isError: true, text: "Not your event type" }));
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("set_calendar_conflict_check refuses a calendar that is not connected", async () => {
    const { caller } = calendarCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_calendar_conflict_check", {
      externalId: "someone@else.com",
      enabled: true,
    });

    expect(result).toEqual(
      expect.objectContaining({
        isError: true,
        text: "Calendar someone@else.com is not one of the user's connected calendars",
      })
    );
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("set_destination_calendar sets an event type's calendar", async () => {
    const { caller, setDestinationCalendar } = calendarCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_destination_calendar", {
      externalId: workCalendar.externalId,
      eventTypeId: 11,
    });

    expect(setDestinationCalendar).toHaveBeenCalledWith({
      integration: "google_calendar",
      externalId: "ada@example.com",
      eventTypeId: 11,
    });
    expect(result.json()).toEqual({
      destinationCalendar: { integration: "google_calendar", externalId: "ada@example.com" },
      eventTypeId: 11,
    });
  });

  it("set_destination_calendar refuses a read-only calendar", async () => {
    const { caller, setDestinationCalendar } = calendarCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "set_destination_calendar", { externalId: holidays.externalId });

    expect(result.isError).toBe(true);
    expect(setDestinationCalendar).not.toHaveBeenCalled();
  });
});
