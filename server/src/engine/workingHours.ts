import { DateTime } from "luxon";
import type { Interval } from "./intervals.js";

export interface WorkingHours {
  /** ISO weekdays: 1 = Monday … 7 = Sunday */
  days: number[];
  /** "HH:mm" in the user's time zone */
  start: string;
  end: string;
}

export const DEFAULT_WORKING_HOURS: WorkingHours = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };

/** Parses "HH:mm" into minutes after midnight. */
export function parseClock(clock: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  if (!match) throw new Error(`Invalid time "${clock}", expected HH:mm`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** The given wall-clock time on the day of `day`, in `day`'s time zone. */
export function atClock(day: DateTime, clock: string): DateTime {
  const minutes = parseClock(clock);
  return day.set({ hour: Math.floor(minutes / 60), minute: minutes % 60, second: 0, millisecond: 0 });
}

/**
 * The working-hours window of each working day that falls inside `range`, clipped to it.
 * Days are built in `timeZone`, so 09:00 stays 09:00 local across daylight-saving changes.
 */
export function workingWindows(range: Interval, hours: WorkingHours, timeZone: string): Interval[] {
  const windows: Interval[] = [];
  let day = DateTime.fromMillis(range.start, { zone: timeZone }).startOf("day");
  while (day.toMillis() < range.end) {
    if (hours.days.includes(day.weekday)) {
      const start = Math.max(atClock(day, hours.start).toMillis(), range.start);
      const end = Math.min(atClock(day, hours.end).toMillis(), range.end);
      if (end > start) windows.push({ start, end });
    }
    day = day.plus({ days: 1 });
  }
  return windows;
}
