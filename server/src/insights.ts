import type { CalendarEvent, Insights } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { DEFAULT_WORKING_HOURS, weekInsights } from "./engine/index.js";
import type { CalendarProvider } from "./providers/CalendarProvider.js";

/** Default focus goal: 2 hours on each working day. */
export const FOCUS_MINUTES_PER_DAY = 120;

/** The week's days and their events, grouped by local date. */
export async function eventsByDay(provider: CalendarProvider, from: DateTime, days: number) {
  const dates = Array.from({ length: days }, (_, i) => from.startOf("day").plus({ days: i }));
  const events = await provider.listEvents({ start: dates[0].toJSDate(), end: dates[0].plus({ days }).toJSDate() });
  const byDay = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const key = DateTime.fromISO(event.start, { zone: from.zoneName! }).toISODate()!;
    byDay.set(key, [...(byDay.get(key) ?? []), event]);
  }
  return { dates, byDay };
}

/** Insights for the Monday–Sunday week containing `day`. */
export async function buildInsights(provider: CalendarProvider, day: DateTime): Promise<Insights> {
  const monday = day.startOf("week");
  const { dates, byDay } = await eventsByDay(provider, monday, 7);
  const week = weekInsights(byDay, dates, DEFAULT_WORKING_HOURS);
  return {
    ...week,
    weekStart: monday.toISODate()!,
    focusGoalMinutes: FOCUS_MINUTES_PER_DAY * DEFAULT_WORKING_HOURS.days.length,
  };
}
