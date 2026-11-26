import type { CalendarEvent } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKING_HOURS,
  type Interval,
  busyFromEvents,
  findFreeSlots,
  findOverlaps,
  mergeIntervals,
  rankSlots,
  subtractIntervals,
  workingWindows,
} from "../src/engine/index.js";
import { DemoCalendarProvider } from "../src/providers/DemoCalendarProvider.js";

const IST = "Asia/Kolkata";
const NY = "America/New_York";

/** Local ISO time ("2026-11-30T09:00") in a zone → epoch ms. */
const at = (local: string, zone = IST) => DateTime.fromISO(local, { zone }).toMillis();
const span = (from: string, to: string, zone = IST): Interval => ({ start: at(from, zone), end: at(to, zone) });
const clock = (ms: number, zone = IST) => DateTime.fromMillis(ms, { zone }).toFormat("ccc HH:mm");

// 2026-11-30 is a Monday.
const monday = span("2026-11-30T00:00", "2026-12-01T00:00");

function slots(overrides: Partial<Parameters<typeof findFreeSlots>[0]> = {}) {
  return findFreeSlots({
    range: monday,
    durationMinutes: 30,
    busy: [],
    timeZone: IST,
    workingHours: DEFAULT_WORKING_HOURS,
    ...overrides,
  }).map((s) => clock(s.start));
}

describe("intervals", () => {
  it("merges overlapping and touching intervals and drops empty ones", () => {
    const merged = mergeIntervals([
      { start: 30, end: 40 },
      { start: 0, end: 10 },
      { start: 5, end: 15 },
      { start: 15, end: 20 },
      { start: 50, end: 50 },
    ]);
    expect(merged).toEqual([
      { start: 0, end: 20 },
      { start: 30, end: 40 },
    ]);
  });

  it("subtracts busy time and keeps the gaps", () => {
    const free = subtractIntervals({ start: 0, end: 100 }, [
      { start: -10, end: 10 },
      { start: 40, end: 60 },
      { start: 90, end: 120 },
    ]);
    expect(free).toEqual([
      { start: 10, end: 40 },
      { start: 60, end: 90 },
    ]);
  });
});

describe("workingWindows", () => {
  it("skips weekends", () => {
    const weekend = span("2026-12-05T00:00", "2026-12-08T00:00"); // Sat → end of Mon
    const windows = workingWindows(weekend, DEFAULT_WORKING_HOURS, IST);
    expect(windows.map((w) => clock(w.start))).toEqual(["Mon 09:00"]);
  });

  it("keeps 09:00 local across the end of daylight saving", () => {
    // US clocks go back on Sunday 2026-11-01: Friday is UTC-4, Monday is UTC-5.
    const range = span("2026-10-30T00:00", "2026-11-03T00:00", NY);
    const windows = workingWindows(range, DEFAULT_WORKING_HOURS, NY);
    expect(windows.map((w) => new Date(w.start).toISOString())).toEqual([
      "2026-10-30T13:00:00.000Z",
      "2026-11-02T14:00:00.000Z",
    ]);
  });

  it("keeps 09:00 local across the start of daylight saving", () => {
    // US clocks go forward on Sunday 2026-03-08: Friday is UTC-5, Monday is UTC-4.
    const range = span("2026-03-06T00:00", "2026-03-10T00:00", NY);
    const windows = workingWindows(range, DEFAULT_WORKING_HOURS, NY);
    expect(windows.map((w) => new Date(w.start).toISOString())).toEqual([
      "2026-03-06T14:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ]);
  });
});

describe("findFreeSlots", () => {
  it("lists every aligned slot in an empty working day", () => {
    const result = slots({ durationMinutes: 60 });
    expect(result[0]).toBe("Mon 09:00");
    expect(result.at(-1)).toBe("Mon 17:00"); // last 60-minute slot that ends by 18:00
    expect(result).toHaveLength(17);
  });

  it("never overlaps busy time", () => {
    const busy = [span("2026-11-30T10:00", "2026-11-30T11:00")];
    const result = slots({ busy });
    expect(result).toContain("Mon 09:30");
    expect(result).not.toContain("Mon 10:00");
    expect(result).not.toContain("Mon 10:30");
    expect(result).toContain("Mon 11:00");
  });

  it("keeps a buffer around busy time", () => {
    const busy = [span("2026-11-30T10:00", "2026-11-30T11:00")];
    const result = slots({ busy, bufferMinutes: 15 });
    expect(result).toContain("Mon 09:00");
    expect(result).not.toContain("Mon 09:30"); // would end at 10:00, inside the buffer
    expect(result).not.toContain("Mon 11:00");
    expect(result).toContain("Mon 11:30"); // first aligned start after 11:15
  });

  it("aligns to the grid when the search starts mid-gap", () => {
    const result = slots({ range: span("2026-11-30T09:10", "2026-12-01T00:00") });
    expect(result[0]).toBe("Mon 09:30");
  });

  it("applies daily earliest and latest bounds", () => {
    const result = slots({ durationMinutes: 60, earliest: "11:00", latest: "13:00" });
    expect(result).toEqual(["Mon 11:00", "Mon 11:30", "Mon 12:00"]);
  });

  it("returns nothing when the day is fully booked", () => {
    const busy = [span("2026-11-30T08:00", "2026-11-30T19:00")];
    expect(slots({ busy })).toEqual([]);
  });
});

describe("rankSlots", () => {
  const range = span("2026-11-30T00:00", "2026-12-02T00:00"); // Monday and Tuesday
  const busy = [span("2026-11-30T10:00", "2026-11-30T11:00")];
  const candidates = findFreeSlots({
    range,
    durationMinutes: 30,
    busy,
    timeZone: IST,
    workingHours: DEFAULT_WORKING_HOURS,
  });

  it("prefers sooner slots with free time around them, on different days", () => {
    const ranked = rankSlots(candidates, { timeZone: IST, busy });
    expect(ranked).toHaveLength(3);
    expect(clock(ranked[0].start)).toBe("Mon 09:00");
    expect(new Set(ranked.map((r) => clock(r.start).slice(0, 3)))).toEqual(new Set(["Mon", "Tue"]));
    expect(ranked[0].reasons).toEqual(["earliest available day", "keeps lunch free", "free time before and after"]);
  });

  it("penalises lunch and back-to-back slots and says why", () => {
    const all = rankSlots(candidates, { timeZone: IST, busy, maxResults: candidates.length });
    const byClock = new Map(all.map((r) => [clock(r.start), r]));
    expect(byClock.get("Mon 13:00")?.reasons).toContain("overlaps lunch");
    expect(byClock.get("Mon 09:30")?.reasons).toContain("back-to-back with another meeting");
    expect(byClock.get("Mon 13:00")!.score).toBeLessThan(byClock.get("Mon 09:00")!.score);
    expect(byClock.get("Mon 09:30")!.score).toBeLessThan(byClock.get("Mon 09:00")!.score);
  });

  it("returns nothing for no candidates", () => {
    expect(rankSlots([], { timeZone: IST, busy: [] })).toEqual([]);
  });
});

describe("events", () => {
  const event = (id: string, start: string, end: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id,
    title: id,
    start: DateTime.fromISO(start, { zone: IST }).toISO()!,
    end: DateTime.fromISO(end, { zone: IST }).toISO()!,
    attendees: [],
    ...extra,
  });

  it("finds overlaps but not events that only touch", () => {
    const overlaps = findOverlaps([
      event("a", "2026-11-30T13:00", "2026-11-30T14:00"),
      event("b", "2026-11-30T13:30", "2026-11-30T14:30"),
      event("c", "2026-11-30T14:30", "2026-11-30T15:30"),
    ]);
    expect(overlaps).toHaveLength(1);
    expect([overlaps[0].a.id, overlaps[0].b.id]).toEqual(["a", "b"]);
    expect(clock(overlaps[0].start)).toBe("Mon 13:30");
    expect(clock(overlaps[0].end)).toBe("Mon 14:00");
  });

  it("finds the deliberate clash in the demo week", async () => {
    const now = DateTime.fromISO("2026-11-25T12:00", { zone: IST });
    const demo = new DemoCalendarProvider(IST, now);
    const week = await demo.listEvents({ start: new Date(at("2026-11-23T00:00")), end: new Date(at("2026-11-30T00:00")) });
    const overlaps = findOverlaps(week);
    expect(overlaps.map((o) => [o.a.title, o.b.title])).toEqual([["Interview: Senior SDE", "Vendor demo: analytics tool"]]);
  });

  it("does not count declined events as busy", () => {
    const me = "me@example.com";
    const busy = busyFromEvents(
      [
        event("going", "2026-11-30T10:00", "2026-11-30T11:00", { attendees: [{ email: me, responseStatus: "accepted" }] }),
        event("declined", "2026-11-30T12:00", "2026-11-30T13:00", { attendees: [{ email: me, responseStatus: "declined" }] }),
      ],
      me,
    );
    expect(busy).toEqual([span("2026-11-30T10:00", "2026-11-30T11:00")]);
  });
});
