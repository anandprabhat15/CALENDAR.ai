import type { CalendarEvent } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { categorize, isMeeting, myResponse } from "./categories.js";
import { findOverlaps, toInterval, type Overlap } from "./events.js";
import { type Interval, MINUTE, mergeIntervals, subtractIntervals } from "./intervals.js";
import { type WorkingHours, workingWindows } from "./workingHours.js";

export interface Streak {
  start: number;
  end: number;
  events: CalendarEvent[];
}

/**
 * Runs of meetings with (almost) no break between them. A gap of `maxGapMinutes` or less, or an
 * overlap, keeps the run going. Only runs of at least `minMeetings` are returned.
 */
export function backToBackStreaks(events: CalendarEvent[], maxGapMinutes = 5, minMeetings = 3): Streak[] {
  const meetings = events
    .filter((e) => isMeeting(e) && myResponse(e) !== "declined")
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const streaks: Streak[] = [];
  let current: Streak | null = null;
  for (const event of meetings) {
    const { start, end } = toInterval(event);
    if (current && start - current.end <= maxGapMinutes * MINUTE) {
      current.events.push(event);
      current.end = Math.max(current.end, end);
    } else {
      if (current && current.events.length >= minMeetings) streaks.push(current);
      current = { start, end, events: [event] };
    }
  }
  if (current && current.events.length >= minMeetings) streaks.push(current);
  return streaks;
}

/** Free stretches of at least `minMinutes` inside the given windows. */
export function freeBlocks(events: CalendarEvent[], windows: Interval[], minMinutes = 30): Interval[] {
  const busy = mergeIntervals(events.filter((e) => myResponse(e) !== "declined").map(toInterval));
  return windows.flatMap((w) => subtractIntervals(w, busy)).filter((b) => b.end - b.start >= minMinutes * MINUTE);
}

export interface DayAnalysis {
  meetings: CalendarEvent[];
  meetingMinutes: number;
  focusMinutes: number;
  /** Free time inside working hours, in blocks of 30 minutes or more. */
  free: Interval[];
  freeMinutes: number;
  overlaps: Overlap[];
  streaks: Streak[];
  /** Group meetings over 15 minutes with no agenda in the description (1:1s and quick check-ins are left out). */
  noAgenda: CalendarEvent[];
  /** Invitations the user hasn't answered. */
  pendingInvites: CalendarEvent[];
}

const minutes = (events: CalendarEvent[]) =>
  mergeIntervals(events.map(toInterval)).reduce((sum, i) => sum + (i.end - i.start) / MINUTE, 0);

/** Everything the daily briefing needs about one day, from that day's events. */
export function analyzeDay(events: CalendarEvent[], day: DateTime, hours: WorkingHours): DayAnalysis {
  const dayRange = { start: day.startOf("day").toMillis(), end: day.endOf("day").toMillis() };
  const attending = events.filter((e) => myResponse(e) !== "declined");
  const meetings = attending.filter(isMeeting);
  const free = freeBlocks(events, workingWindows(dayRange, hours, day.zoneName!));
  return {
    meetings,
    meetingMinutes: minutes(meetings),
    focusMinutes: minutes(attending.filter((e) => categorize(e) === "focus")),
    free,
    freeMinutes: free.reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0),
    overlaps: findOverlaps(attending),
    streaks: backToBackStreaks(events),
    noAgenda: meetings.filter((e) => {
      const { start, end } = toInterval(e);
      return !e.description?.trim() && end - start > 15 * MINUTE && ["team", "external", "interview"].includes(categorize(e));
    }),
    pendingInvites: events.filter((e) => myResponse(e) === "needsAction"),
  };
}

/** Today if there's still working time left today, otherwise the next working day. */
export function briefingDay(now: DateTime, hours: WorkingHours): DateTime {
  const endToday = workingWindows(
    { start: now.toMillis(), end: now.endOf("day").toMillis() },
    hours,
    now.zoneName!,
  );
  if (endToday.length > 0) return now.startOf("day");
  let day = now.startOf("day").plus({ days: 1 });
  while (!hours.days.includes(day.weekday)) day = day.plus({ days: 1 });
  return day;
}
