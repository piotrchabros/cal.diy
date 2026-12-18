import { describe, expect, it, vi } from "vitest";
import { callTool, connectTestClient, fakeCaller } from "./mcpTestClient";

const at = (iso: string) => new Date(iso);

const storedSchedule = {
  id: 4,
  name: "Working hours",
  timeZone: "Europe/Warsaw",
  isDefault: true,
  availability: [
    {
      days: [1, 2, 3, 4, 5],
      date: null,
      startTime: at("1970-01-01T09:00:00Z"),
      endTime: at("1970-01-01T17:00:00Z"),
    },
    {
      days: [],
      date: at("2026-12-24T00:00:00Z"),
      startTime: at("1970-01-01T00:00:00Z"),
      endTime: at("1970-01-01T00:00:00Z"),
    },
  ],
};

function availabilityCaller(overrides: { schedules?: unknown[] } = {}) {
  const list = vi.fn().mockResolvedValue({ schedules: overrides.schedules ?? [storedSchedule] });
  const create = vi.fn().mockResolvedValue({ schedule: { id: 4 } });
  const update = vi.fn().mockResolvedValue({});
  const del = vi.fn().mockResolvedValue({});
  const caller = fakeCaller({ availability: { list, schedule: { create, update, delete: del } } });
  return { caller, list, create, update, del };
}

const weekdays9to17 = [
  [],
  [{ start: at("1970-01-01T09:00:00Z"), end: at("1970-01-01T17:00:00Z") }],
  [{ start: at("1970-01-01T09:00:00Z"), end: at("1970-01-01T17:00:00Z") }],
  [{ start: at("1970-01-01T09:00:00Z"), end: at("1970-01-01T17:00:00Z") }],
  [{ start: at("1970-01-01T09:00:00Z"), end: at("1970-01-01T17:00:00Z") }],
  [{ start: at("1970-01-01T09:00:00Z"), end: at("1970-01-01T17:00:00Z") }],
  [],
];

describe("availability MCP tools", () => {
  it("are offered only with the WRITE_AVAILABILITY scope", async () => {
    const client = await connectTestClient({ caller: fakeCaller({}), scopes: ["READ_BOOKING"] });

    const names = (await client.listTools()).tools.map((tool) => tool.name);

    expect(names).toContain("list_availability_schedules");
    expect(names).not.toContain("create_availability_schedule");
  });

  it("create_availability_schedule turns weekly hours into one list of ranges per weekday", async () => {
    const { caller, create, update } = availabilityCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "create_availability_schedule", {
      name: "Working hours",
      weeklyHours: [{ days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00" }],
      eventTypeId: 11,
    });

    expect(create).toHaveBeenCalledWith({ name: "Working hours", schedule: weekdays9to17, eventTypeId: 11 });
    expect(update).not.toHaveBeenCalled();
    expect(result.json()).toEqual({
      id: 4,
      name: "Working hours",
      timeZone: "Europe/Warsaw",
      isDefault: true,
      weeklyHours: [{ days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00" }],
      dateOverrides: [{ date: "2026-12-24", ranges: [] }],
    });
  });

  it("create_availability_schedule sets the time zone, overrides and default the create procedure cannot", async () => {
    const { caller, update } = availabilityCaller();
    const client = await connectTestClient({ caller });

    await callTool(client, "create_availability_schedule", {
      name: "New York hours",
      weeklyHours: [{ days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00" }],
      timeZone: "America/New_York",
      dateOverrides: [
        { date: "2026-12-24", ranges: [] },
        { date: "2026-12-31", ranges: [{ startTime: "10:00", endTime: "12:00" }] },
      ],
      isDefault: true,
    });

    expect(update).toHaveBeenCalledWith({
      scheduleId: 4,
      name: "New York hours",
      timeZone: "America/New_York",
      schedule: weekdays9to17,
      dateOverrides: [
        { start: at("2026-12-24T00:00:00Z"), end: at("2026-12-24T00:00:00Z") },
        { start: at("2026-12-31T10:00:00Z"), end: at("2026-12-31T12:00:00Z") },
      ],
      isDefault: true,
    });
  });

  it("refuses hours that end before they start", async () => {
    const { caller, create } = availabilityCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "create_availability_schedule", {
      name: "Backwards",
      weeklyHours: [{ days: [1], startTime: "17:00", endTime: "09:00" }],
    });

    expect(result.isError).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it("update_availability_schedule keeps the hours it is not asked to change", async () => {
    const { caller, update } = availabilityCaller();
    const client = await connectTestClient({ caller });

    await callTool(client, "update_availability_schedule", { scheduleId: 4, timeZone: "Europe/London" });

    expect(update).toHaveBeenCalledWith({
      scheduleId: 4,
      name: "Working hours",
      timeZone: "Europe/London",
      schedule: weekdays9to17,
      dateOverrides: [{ start: at("2026-12-24T00:00:00Z"), end: at("2026-12-24T00:00:00Z") }],
      isDefault: undefined,
    });
  });

  it("update_availability_schedule reports a schedule the user does not have as not found", async () => {
    const { caller, update } = availabilityCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "update_availability_schedule", { scheduleId: 99, name: "Mine" });

    expect(result).toEqual(
      expect.objectContaining({ isError: true, text: "Availability schedule 99 not found" })
    );
    expect(update).not.toHaveBeenCalled();
  });

  it("delete_availability_schedule refuses to delete the last schedule", async () => {
    const { caller, del } = availabilityCaller();
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "delete_availability_schedule", { scheduleId: 4 });

    expect(result).toEqual(
      expect.objectContaining({ isError: true, text: "The last availability schedule cannot be deleted" })
    );
    expect(del).not.toHaveBeenCalled();
  });

  it("delete_availability_schedule deletes one of several schedules", async () => {
    const { caller, del } = availabilityCaller({ schedules: [storedSchedule, { ...storedSchedule, id: 5 }] });
    const client = await connectTestClient({ caller });

    const result = await callTool(client, "delete_availability_schedule", { scheduleId: 5 });

    expect(del).toHaveBeenCalledWith({ scheduleId: 5 });
    expect(result.json()).toEqual({ deleted: true, scheduleId: 5 });
  });
});
