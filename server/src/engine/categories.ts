import type { CalendarEvent } from "@calendar-ai/shared";

/** Mirrors the client's colour categories (client/src/eventKind.ts); keep the rules in step. */
export type EventCategory = "team" | "oneOnOne" | "external" | "focus" | "interview";

const domain = (email: string) => email.split("@")[1]?.toLowerCase();

export function categorize(event: CalendarEvent): EventCategory {
  const title = event.title.toLowerCase();
  if (title.startsWith("focus")) return "focus";
  if (title.includes("interview")) return "interview";

  const me = event.attendees.find((a) => a.self);
  if (me && event.attendees.some((a) => domain(a.email) !== domain(me.email))) return "external";

  const others = event.attendees.filter((a) => !a.self);
  if (others.length === 0) return "focus"; // time blocked alone
  return others.length === 1 ? "oneOnOne" : "team";
}

/** A meeting involves other people; solo blocks (focus time, reminders) don't count. */
export function isMeeting(event: CalendarEvent): boolean {
  return event.attendees.some((a) => !a.self);
}

/** The user's own RSVP on an event, if they're on the guest list. */
export function myResponse(event: CalendarEvent) {
  return event.attendees.find((a) => a.self)?.responseStatus;
}
