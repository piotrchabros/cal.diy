import { ErrorWithCode } from "@calcom/lib/errors";
import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpCaller, McpContext } from "../context/createMcpContext";
import {
  dateOverridesSchema,
  readStoredAvailability,
  toOverrideRanges,
  toWeekSchedule,
  weeklyHoursSchema,
} from "./availabilityFormat";
import { registerScopedTool } from "./registerScopedTool";

const nameSchema = z.string().trim().min(1).max(100);
const timeZoneSchema = z.string().min(1).max(100).describe("IANA time zone, such as Europe/Warsaw");

async function findSchedule(caller: McpCaller, scheduleId: number) {
  const { schedules } = await caller.viewer.availability.list();
  const schedule = schedules.find((candidate) => candidate.id === scheduleId);
  if (!schedule) throw ErrorWithCode.Factory.NotFound(`Availability schedule ${scheduleId} not found`);
  return { schedule, scheduleCount: schedules.length };
}

async function describeSchedule(caller: McpCaller, scheduleId: number) {
  const { schedule } = await findSchedule(caller, scheduleId);
  return {
    id: schedule.id,
    name: schedule.name,
    timeZone: schedule.timeZone,
    isDefault: schedule.isDefault,
    ...readStoredAvailability(schedule.availability),
  };
}

export function registerAvailabilityTools(server: McpServer, context: McpContext): void {
  const { caller, user } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "create_availability_schedule",
      title: "Create an availability schedule",
      description:
        "Creates an availability schedule: the weekly hours the user can be booked, in a time zone, with optional date overrides. Pass eventTypeId to make a personal event type use it. Returns the new schedule.",
      scope: AccessScope.WRITE_AVAILABILITY,
      inputSchema: {
        name: nameSchema,
        weeklyHours: weeklyHoursSchema,
        timeZone: timeZoneSchema.optional().describe("Defaults to the user's time zone"),
        dateOverrides: dateOverridesSchema.optional(),
        isDefault: z.boolean().optional().describe("Use it for every event type without its own schedule"),
        eventTypeId: z.number().int().positive().optional(),
      },
    },
    async (input) => {
      const weekSchedule = toWeekSchedule(input.weeklyHours);
      const { schedule } = await caller.viewer.availability.schedule.create({
        name: input.name,
        schedule: weekSchedule,
        eventTypeId: input.eventTypeId,
      });
      // The create procedure takes neither a time zone nor overrides; it uses the user's time zone.
      const needsUpdate =
        (input.timeZone && input.timeZone !== user.timeZone) ||
        input.dateOverrides?.length ||
        input.isDefault;
      if (needsUpdate) {
        await caller.viewer.availability.schedule.update({
          scheduleId: schedule.id,
          name: input.name,
          timeZone: input.timeZone ?? user.timeZone,
          schedule: weekSchedule,
          dateOverrides: toOverrideRanges(input.dateOverrides ?? []),
          isDefault: input.isDefault,
        });
      }
      return describeSchedule(caller, schedule.id);
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "update_availability_schedule",
      title: "Update an availability schedule",
      description:
        "Changes an availability schedule; only the fields passed change. weeklyHours and dateOverrides each replace the whole current list, so send every entry to keep. Returns the updated schedule.",
      scope: AccessScope.WRITE_AVAILABILITY,
      inputSchema: {
        scheduleId: z.number().int().positive(),
        name: nameSchema.optional(),
        weeklyHours: weeklyHoursSchema.optional(),
        timeZone: timeZoneSchema.optional(),
        dateOverrides: dateOverridesSchema.optional(),
        isDefault: z.literal(true).optional().describe("Make it the default schedule"),
      },
    },
    async (input) => {
      const { schedule } = await findSchedule(caller, input.scheduleId);
      const current = readStoredAvailability(schedule.availability);
      // The procedure rewrites every hour of the schedule, so the hours not being changed are sent back.
      await caller.viewer.availability.schedule.update({
        scheduleId: input.scheduleId,
        name: input.name ?? schedule.name,
        timeZone: input.timeZone ?? schedule.timeZone ?? user.timeZone,
        schedule: toWeekSchedule(input.weeklyHours ?? current.weeklyHours),
        dateOverrides: toOverrideRanges(input.dateOverrides ?? current.dateOverrides),
        isDefault: input.isDefault,
      });
      return describeSchedule(caller, input.scheduleId);
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "delete_availability_schedule",
      title: "Delete an availability schedule",
      description:
        "Deletes an availability schedule. Event types using it fall back to the default schedule; deleting the default makes another schedule the default. The last schedule cannot be deleted.",
      scope: AccessScope.WRITE_AVAILABILITY,
      inputSchema: { scheduleId: z.number().int().positive() },
      annotations: { destructiveHint: true },
    },
    async ({ scheduleId }) => {
      const { scheduleCount } = await findSchedule(caller, scheduleId);
      if (scheduleCount === 1) {
        throw ErrorWithCode.Factory.BadRequest("The last availability schedule cannot be deleted");
      }
      await caller.viewer.availability.schedule.delete({ scheduleId });
      return { deleted: true, scheduleId };
    }
  );
}
