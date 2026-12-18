import { z } from "zod";

// Schedules store wall-clock times of day as times on 1970-01-01 UTC, and override dates as UTC dates,
// whatever the schedule's time zone is.

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type StoredAvailability = { days: number[]; date: Date | null; startTime: Date; endTime: Date };

function onDate(date: string, timeOfDay: string): Date {
  return new Date(`${date}T${timeOfDay}:00.000Z`);
}

export const timeOfDaySchema = z.string().regex(TIME_OF_DAY, "Use HH:MM between 00:00 and 23:59");

export const timeRangeSchema = z
  .object({ startTime: timeOfDaySchema, endTime: timeOfDaySchema })
  .refine((range) => range.startTime < range.endTime, "startTime must be before endTime");

export const weeklyHoursSchema = z
  .array(
    z
      .object({
        days: z
          .array(z.number().int().min(0).max(6))
          .min(1)
          .describe("Weekdays, 0 is Sunday and 6 is Saturday"),
        startTime: timeOfDaySchema,
        endTime: timeOfDaySchema,
      })
      .refine((entry) => entry.startTime < entry.endTime, "startTime must be before endTime")
  )
  .max(50)
  .describe("Working hours per weekday; days missing from every entry are unavailable");

export const dateOverridesSchema = z
  .array(
    z.object({
      date: z
        .string()
        .regex(DATE, "Use YYYY-MM-DD")
        .refine((date) => !Number.isNaN(Date.parse(date)), "Not a calendar date"),
      ranges: z.array(timeRangeSchema).max(10).describe("Hours that day; an empty list means unavailable"),
    })
  )
  .max(366)
  .describe("Days whose hours differ from the weekly hours");

export type WeeklyHours = z.infer<typeof weeklyHoursSchema>;
export type DateOverrides = z.infer<typeof dateOverridesSchema>;
export type TimeRange = { start: Date; end: Date };

export function toTimeOfDay(value: Date): string {
  return value.toISOString().slice(11, 16);
}

// The procedures take one list of ranges per weekday, Sunday first.
export function toWeekSchedule(weeklyHours: WeeklyHours): TimeRange[][] {
  const week: TimeRange[][] = [[], [], [], [], [], [], []];
  for (const entry of weeklyHours) {
    for (const day of Array.from(new Set(entry.days))) {
      week[day].push({
        start: onDate("1970-01-01", entry.startTime),
        end: onDate("1970-01-01", entry.endTime),
      });
    }
  }
  return week;
}

// An unavailable day is stored as a single empty range at midnight, as the app's date override picker does.
export function toOverrideRanges(dateOverrides: DateOverrides): TimeRange[] {
  return dateOverrides.flatMap(({ date, ranges }) =>
    ranges.length === 0
      ? [{ start: onDate(date, "00:00"), end: onDate(date, "00:00") }]
      : ranges.map((range) => ({ start: onDate(date, range.startTime), end: onDate(date, range.endTime) }))
  );
}

export function readStoredAvailability(rows: StoredAvailability[]): {
  weeklyHours: WeeklyHours;
  dateOverrides: DateOverrides;
} {
  const weeklyHours: WeeklyHours = [];
  const overridesByDate = new Map<string, DateOverrides[number]["ranges"]>();
  for (const row of rows) {
    const startTime = toTimeOfDay(row.startTime);
    const endTime = toTimeOfDay(row.endTime);
    if (!row.date) {
      weeklyHours.push({ days: row.days, startTime, endTime });
      continue;
    }
    const date = row.date.toISOString().slice(0, 10);
    const ranges = overridesByDate.get(date) ?? [];
    if (startTime !== endTime) ranges.push({ startTime, endTime });
    overridesByDate.set(date, ranges);
  }
  const dateOverrides = Array.from(overridesByDate, ([date, ranges]) => ({ date, ranges }));
  return { weeklyHours, dateOverrides };
}
