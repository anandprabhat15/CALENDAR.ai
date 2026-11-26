import type { CalendarEvent } from "@calendar-ai/shared";
import type { DateTime } from "luxon";
import { type EventCategory, categorize, isMeeting, myResponse } from "./categories.js";
import { analyzeDay } from "./day.js";
import { toInterval } from "./events.js";
import { type Interval, MINUTE } from "./intervals.js";
import { findFreeSlots } from "./slots.js";
import { type WorkingHours, workingWindows } from "./workingHours.js";

export interface DayLoad {
  date: string;
  meetingMinutes: number;
  focusMinutes: number;
  freeMinutes: number;
  workingMinutes: number;
}

export interface WeekInsights {
  days: DayLoad[];
  meetingCount: number;
  meetingMinutes: number;
  focusMinutes: number;
  freeMinutes: number;
  workingMinutes: number;
  /** Minutes per category (meetings and solo blocks), for the meeting-mix chart. */
  byCategory: Record<EventCategory, number>;
  backToBackRuns: number;
  /** Free stretches of 90 minutes or more: real room for deep work. */
  deepWorkBlocks: number;
  busiestDay: string | null;
}

const length = (i: Interval) => (i.end - i.start) / MINUTE;

/** Where the week's time goes, from the events of each working day in `days`. */
export function weekInsights(eventsByDay: Map<string, CalendarEvent[]>, days: DateTime[], hours: WorkingHours): WeekInsights {
  const byCategory: Record<EventCategory, number> = { team: 0, oneOnOne: 0, external: 0, focus: 0, interview: 0 };
  const loads: DayLoad[] = [];
  let meetingCount = 0;
  let backToBackRuns = 0;
  let deepWorkBlocks = 0;

  for (const day of days.filter((d) => hours.days.includes(d.weekday))) {
    const events = eventsByDay.get(day.toISODate()!) ?? [];
    const analysis = analyzeDay(events, day, hours);
    const window = workingWindows({ start: day.startOf("day").toMillis(), end: day.endOf("day").toMillis() }, hours, day.zoneName!);
    loads.push({
      date: day.toISODate()!,
      meetingMinutes: Math.round(analysis.meetingMinutes),
      focusMinutes: Math.round(analysis.focusMinutes),
      freeMinutes: Math.round(analysis.freeMinutes),
      workingMinutes: window.reduce((sum, w) => sum + length(w), 0),
    });
    for (const event of events.filter((e) => myResponse(e) !== "declined")) {
      byCategory[categorize(event)] += length(toInterval(event));
      if (isMeeting(event)) meetingCount++;
    }
    backToBackRuns += analysis.streaks.length;
    deepWorkBlocks += analysis.free.filter((b) => length(b) >= 90).length;
  }

  const sum = (key: keyof DayLoad) => loads.reduce((total, d) => total + (d[key] as number), 0);
  const busiest = [...loads].sort((a, b) => b.meetingMinutes - a.meetingMinutes)[0];
  return {
    days: loads,
    meetingCount,
    meetingMinutes: sum("meetingMinutes"),
    focusMinutes: sum("focusMinutes"),
    freeMinutes: sum("freeMinutes"),
    workingMinutes: sum("workingMinutes"),
    byCategory,
    backToBackRuns,
    deepWorkBlocks,
    busiestDay: busiest && busiest.meetingMinutes > 0 ? busiest.date : null,
  };
}

export interface FocusPlan {
  /** Minutes of focus wanted per working day, counting focus already booked. */
  targetMinutesPerDay: number;
  /** Shortest block worth booking. Default 60. */
  minMinutes?: number;
  /** Longest single block. Default 120. */
  maxMinutes?: number;
}

/**
 * Focus blocks to top each working day up to the target: the earliest free stretch that fits,
 * as long as possible up to maxMinutes, never shorter than minMinutes, starting on the half hour.
 * Days already at the target, and time already past, are left alone.
 */
export function planFocusBlocks(
  eventsByDay: Map<string, CalendarEvent[]>,
  days: DateTime[],
  hours: WorkingHours,
  now: DateTime,
  plan: FocusPlan,
): Interval[] {
  const min = plan.minMinutes ?? 60;
  const max = plan.maxMinutes ?? 120;
  const blocks: Interval[] = [];

  for (const day of days.filter((d) => hours.days.includes(d.weekday))) {
    const events = eventsByDay.get(day.toISODate()!) ?? [];
    const busy = events.filter((e) => myResponse(e) !== "declined").map(toInterval);
    let needed = plan.targetMinutesPerDay - analyzeDay(events, day, hours).focusMinutes;
    const range = { start: Math.max(day.startOf("day").toMillis(), now.toMillis()), end: day.endOf("day").toMillis() };

    while (needed >= min) {
      let booked: Interval | undefined;
      // Try the longest useful block first, then shorter ones, in 30-minute steps.
      for (let minutes = Math.min(max, Math.ceil(needed / 30) * 30); minutes >= min && !booked; minutes -= 30) {
        booked = findFreeSlots({ range, durationMinutes: minutes, busy: [...busy, ...blocks], timeZone: day.zoneName!, workingHours: hours })[0];
      }
      if (!booked) break;
      blocks.push(booked);
      needed -= length(booked);
    }
  }
  return blocks;
}
