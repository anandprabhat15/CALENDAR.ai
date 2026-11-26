import type { Briefing, BriefingEntry, CalendarEvent } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { DEFAULT_WORKING_HOURS, analyzeDay, briefingDay, findOverlaps, myResponse } from "./engine/index.js";
import type { CalendarProvider } from "./providers/CalendarProvider.js";

const range = (start: DateTime, end: DateTime) => ({ start: start.toJSDate(), end: end.toJSDate() });

function entry(event: CalendarEvent, zone: string): BriefingEntry {
  return { id: event.id, title: event.title, start: iso(Date.parse(event.start), zone), end: iso(Date.parse(event.end), zone) };
}

const iso = (ms: number, zone: string) => DateTime.fromMillis(ms, { zone }).toISO()!;

/**
 * The day at a glance plus problems coming up this week. Plain code over the calendar, so it's
 * instant and costs no AI quota; the assistant can then help fix what it finds.
 */
export async function buildBriefing(provider: CalendarProvider, now: DateTime): Promise<Briefing> {
  const zone = now.zoneName!;
  const hours = DEFAULT_WORKING_HOURS;
  const day = briefingDay(now, hours);
  const analysis = analyzeDay(await provider.listEvents(range(day, day.plus({ days: 1 }))), day, hours);

  const week = await provider.listEvents(range(now, now.startOf("day").plus({ days: 8 })));
  const upcoming = week.filter((e) => Date.parse(e.end) > now.toMillis());
  const longest = [...analysis.free].sort((a, b) => b.end - b.start - (a.end - a.start))[0];

  return {
    date: day.toISODate()!,
    label: day.hasSame(now, "day") ? "Today" : day.hasSame(now.plus({ days: 1 }), "day") ? "Tomorrow" : day.toFormat("cccc"),
    meetingCount: analysis.meetings.length,
    meetingMinutes: Math.round(analysis.meetingMinutes),
    focusMinutes: Math.round(analysis.focusMinutes),
    freeMinutes: Math.round(analysis.freeMinutes),
    longestFree: longest ? { start: iso(longest.start, zone), end: iso(longest.end, zone) } : null,
    streaks: analysis.streaks.map((s) => ({ start: iso(s.start, zone), end: iso(s.end, zone), titles: s.events.map((e) => e.title) })),
    noAgenda: analysis.noAgenda.map((e) => entry(e, zone)),
    conflicts: findOverlaps(upcoming.filter((e) => myResponse(e) !== "declined")).map((o) => ({
      a: entry(o.a, zone),
      b: entry(o.b, zone),
      start: iso(o.start, zone),
      end: iso(o.end, zone),
    })),
    pendingInvites: upcoming.filter((e) => myResponse(e) === "needsAction").map((e) => entry(e, zone)),
  };
}
