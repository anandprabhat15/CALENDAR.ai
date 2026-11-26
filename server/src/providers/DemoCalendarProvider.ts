import { randomUUID } from "node:crypto";
import type { Attendee, CalendarEvent, RsvpResponse } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { type Interval, overlaps, toInterval } from "../engine/index.js";
import type { CalendarProvider, EventChanges, NewEvent, TimeRange } from "./CalendarProvider.js";

const people = {
  me: { email: "you@demo.calendar.ai", name: "You", self: true },
  priya: { email: "priya@demo.calendar.ai", name: "Priya Sharma" },
  rahul: { email: "rahul@demo.calendar.ai", name: "Rahul Verma" },
  meera: { email: "meera@demo.calendar.ai", name: "Meera Iyer" },
  arjun: { email: "arjun@demo.calendar.ai", name: "Arjun Mehta" },
  alex: { email: "alex@northwind.example", name: "Alex Chen (Northwind)" },
  dana: { email: "dana@acme.example", name: "Dana Lee (Acme)" },
} satisfies Record<string, Attendee>;

const team = [people.priya, people.rahul, people.meera];

interface Seed {
  day: number; // 0 = Monday
  time: string; // "HH:mm" in the demo time zone
  minutes: number;
  title: string;
  with?: Attendee[];
  description?: string;
  location?: string;
  /** Which weeks it appears in: this week only (default), next week only, or both. */
  weeks?: "this" | "next" | "both";
  /** An invitation the user hasn't answered yet. */
  invite?: boolean;
}

// A realistic week for a product lead. Some problems are deliberate, so later phases have
// something to find: Wednesday has an overlap (interview vs vendor demo) and a back-to-back
// streak, the interview has no agenda, and two invitations are waiting for an answer, one of
// which (next Tuesday) clashes with sprint planning.
const seeds: Seed[] = [
  ...[0, 1, 2, 3, 4].map((day): Seed => ({
    day, time: "09:30", minutes: 15, title: "Daily standup", with: team, location: "Google Meet", weeks: "both",
  })),
  { day: 0, time: "11:00", minutes: 30, title: "1:1 Priya", with: [people.priya], weeks: "both" },
  {
    day: 0, time: "14:00", minutes: 60, title: "Customer call: Northwind", with: [people.alex, people.priya],
    description: "Agenda: renewal terms, SSO rollout timeline, open support tickets.", location: "Zoom",
  },
  { day: 1, time: "10:00", minutes: 120, title: "Focus: Q1 roadmap draft" },
  {
    day: 1, time: "14:00", minutes: 60, title: "Sprint planning", with: team,
    description: "Review backlog, commit sprint scope.", weeks: "both",
  },
  { day: 2, time: "10:00", minutes: 30, title: "1:1 Rahul", with: [people.rahul], weeks: "both" },
  { day: 2, time: "13:00", minutes: 60, title: "Interview: Senior SDE", with: [people.arjun] },
  { day: 2, time: "13:30", minutes: 60, title: "Vendor demo: analytics tool", with: [people.meera] },
  { day: 2, time: "14:30", minutes: 60, title: "Design critique", with: [people.meera, people.rahul] },
  { day: 3, time: "12:00", minutes: 60, title: "Lunch with Arjun", with: [people.arjun], location: "Cafeteria" },
  {
    day: 3, time: "16:00", minutes: 60, title: "Product review", with: [people.meera, people.arjun],
    description: "Demo of the new onboarding flow.", weeks: "both",
  },
  { day: 4, time: "15:00", minutes: 30, title: "1:1 Meera", with: [people.meera], weeks: "both" },
  { day: 4, time: "16:00", minutes: 30, title: "Weekly wrap-up", with: team, weeks: "both" },
  {
    day: 3, time: "15:00", minutes: 45, title: "Quarterly all-hands", with: [...team, people.arjun], invite: true,
    description: "Company results and Q1 priorities.", location: "Auditorium",
  },
  {
    day: 1, time: "14:30", minutes: 30, title: "Partner sync: Acme", with: [people.dana], invite: true, weeks: "next",
    description: "Integration timeline and pricing questions.",
  },
];

// Colleagues' own meetings that the user isn't in, every week. With the shared meetings above,
// this is what the free/busy lookup returns for them.
const privateBusy: { who: Attendee; day: number; time: string; minutes: number }[] = [
  { who: people.priya, day: 1, time: "15:00", minutes: 120 },
  { who: people.priya, day: 3, time: "10:00", minutes: 120 },
  { who: people.rahul, day: 0, time: "15:00", minutes: 90 },
  { who: people.rahul, day: 3, time: "14:00", minutes: 90 },
  { who: people.meera, day: 2, time: "10:30", minutes: 90 },
  { who: people.meera, day: 4, time: "10:00", minutes: 60 },
  { who: people.arjun, day: 1, time: "11:00", minutes: 90 },
  { who: people.arjun, day: 4, time: "10:00", minutes: 120 },
];

function at(monday: DateTime, day: number, time: string): DateTime {
  const [hour, minute] = time.split(":").map(Number);
  return monday.plus({ days: day }).set({ hour, minute });
}

function inWeek(seed: Seed, weekIndex: number): boolean {
  const weeks = seed.weeks ?? "this";
  return weeks === "both" || (weeks === "this" ? weekIndex === 0 : weekIndex === 1);
}

function buildWeek(monday: DateTime, weekIndex: number): CalendarEvent[] {
  return seeds
    .filter((seed) => inWeek(seed, weekIndex))
    .map((seed, i) => {
      const start = at(monday, seed.day, seed.time);
      const me: Attendee = seed.invite ? { ...people.me, responseStatus: "needsAction" } : people.me;
      return {
        id: `demo-${weekIndex}-${i}`,
        title: seed.title,
        start: start.toISO()!,
        end: start.plus({ minutes: seed.minutes }).toISO()!,
        description: seed.description,
        location: seed.location,
        attendees: seed.with ? [me, ...seed.with] : [],
      };
    });
}

// An in-memory calendar holding this week and next, laid out relative to the current week,
// so the demo always looks current. Reviewers can use it without a Google account.
export class DemoCalendarProvider implements CalendarProvider {
  readonly self: Attendee = people.me;
  private readonly events: CalendarEvent[];
  private readonly privateBusy: { email: string; interval: Interval }[];

  constructor(timeZone: string, now: DateTime = DateTime.now()) {
    const monday = now.setZone(timeZone).startOf("week"); // Luxon weeks start on Monday
    const weeks = [monday, monday.plus({ weeks: 1 })];
    this.events = weeks.flatMap((week, i) => buildWeek(week, i));
    this.privateBusy = weeks.flatMap((week) =>
      privateBusy.map((b) => {
        const start = at(week, b.day, b.time);
        return { email: b.who.email, interval: { start: start.toMillis(), end: start.plus({ minutes: b.minutes }).toMillis() } };
      }),
    );
  }

  async listEvents({ start, end }: TimeRange): Promise<CalendarEvent[]> {
    return this.events
      .filter((event) => new Date(event.start) < end && new Date(event.end) > start)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  }

  async findPeople(query: string): Promise<Attendee[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return Object.values(people).filter((p) => {
      if (p === people.me) return false;
      const name = p.name.toLowerCase();
      // "priya", "priya sharma", "sharma" and the exact email all match.
      return p.email.toLowerCase() === q || name.startsWith(q) || name.split(/\s+/).some((word) => word.startsWith(q));
    });
  }

  async getBusy(emails: string[], range: TimeRange): Promise<Map<string, Interval[]>> {
    const window = { start: range.start.getTime(), end: range.end.getTime() };
    const known = new Set(Object.values(people).map((p) => p.email));
    const result = new Map<string, Interval[]>();
    for (const email of emails.filter((e) => known.has(e))) {
      const shared = this.events.filter((e) => e.attendees.some((a) => a.email === email)).map(toInterval);
      const own = this.privateBusy.filter((b) => b.email === email).map((b) => b.interval);
      result.set(email, [...shared, ...own].filter((i) => overlaps(i, window)));
    }
    return result;
  }

  async getEvent(id: string): Promise<CalendarEvent | undefined> {
    return this.events.find((e) => e.id === id);
  }

  async createEvent(input: NewEvent): Promise<CalendarEvent> {
    const event: CalendarEvent = {
      id: `demo-new-${randomUUID()}`,
      title: input.title,
      start: input.start,
      end: input.end,
      description: input.description,
      location: input.location,
      attendees: input.attendees.length > 0 ? [people.me, ...input.attendees] : [],
    };
    this.events.push(event);
    return event;
  }

  async updateEvent(id: string, changes: EventChanges): Promise<CalendarEvent> {
    const index = this.events.findIndex((e) => e.id === id);
    if (index === -1) throw new Error(`No event with id ${id}`);
    const updated = { ...this.events[index], ...changes };
    this.events[index] = updated;
    return updated;
  }

  async deleteEvent(id: string): Promise<void> {
    const index = this.events.findIndex((e) => e.id === id);
    if (index === -1) throw new Error(`No event with id ${id}`);
    this.events.splice(index, 1);
  }

  async respond(id: string, response: RsvpResponse): Promise<CalendarEvent> {
    const index = this.events.findIndex((e) => e.id === id);
    if (index === -1) throw new Error(`No event with id ${id}`);
    const event = this.events[index];
    if (!event.attendees.some((a) => a.self)) throw new Error("You're not a guest of this event");
    const updated = { ...event, attendees: event.attendees.map((a) => (a.self ? { ...a, responseStatus: response } : a)) };
    this.events[index] = updated;
    return updated;
  }
}
