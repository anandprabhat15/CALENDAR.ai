import type { CalendarEvent } from "@calendar-ai/shared";

export type EventKind = "team" | "oneOnOne" | "external" | "focus" | "interview";

export const eventKinds: { kind: EventKind; label: string }[] = [
  { kind: "team", label: "Team" },
  { kind: "oneOnOne", label: "1:1" },
  { kind: "external", label: "External" },
  { kind: "focus", label: "Focus" },
  { kind: "interview", label: "Interview" },
];

const domain = (email: string) => email.split("@")[1]?.toLowerCase();

/** A colour category for the grid, inferred from the title and who's invited. */
export function eventKind(event: CalendarEvent): EventKind {
  const title = event.title.toLowerCase();
  if (title.startsWith("focus")) return "focus";
  if (title.includes("interview")) return "interview";

  const me = event.attendees.find((a) => a.self);
  if (me && event.attendees.some((a) => domain(a.email) !== domain(me.email))) return "external";

  const others = event.attendees.filter((a) => !a.self);
  if (others.length === 0) return "focus"; // time blocked alone
  return others.length === 1 ? "oneOnOne" : "team";
}
