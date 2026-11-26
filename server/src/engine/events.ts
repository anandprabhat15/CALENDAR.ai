import type { CalendarEvent } from "@calendar-ai/shared";
import type { Interval } from "./intervals.js";

export function toInterval(event: CalendarEvent): Interval {
  return { start: Date.parse(event.start), end: Date.parse(event.end) };
}

/** The user's busy time: every event except the ones they declined. */
export function busyFromEvents(events: CalendarEvent[], selfEmail: string): Interval[] {
  return events
    .filter((e) => e.attendees.find((a) => a.email === selfEmail)?.responseStatus !== "declined")
    .map(toInterval);
}

export interface Overlap {
  a: CalendarEvent;
  b: CalendarEvent;
  /** The time both events claim. */
  start: number;
  end: number;
}

/** Every pair of events that overlap. Events that only touch (one ends as the next starts) don't count. */
export function findOverlaps(events: CalendarEvent[]): Overlap[] {
  const sorted = [...events].sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
  const result: Overlap[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = toInterval(sorted[i]);
    for (let j = i + 1; j < sorted.length; j++) {
      const b = toInterval(sorted[j]);
      if (b.start >= a.end) break; // sorted by start, so nothing later can overlap a
      result.push({ a: sorted[i], b: sorted[j], start: b.start, end: Math.min(a.end, b.end) });
    }
  }
  return result;
}
