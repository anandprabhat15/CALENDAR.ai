// Types shared by the server and the client: the shape of the JSON that crosses the API.
// This file only holds types (nothing here runs), so the package needs no build step.
// Always import from it with `import type`.

export type ResponseStatus = "accepted" | "declined" | "tentative" | "needsAction";

export interface Attendee {
  email: string;
  name?: string;
  responseStatus?: ResponseStatus;
  /** True for the signed-in user (Google's API marks attendees the same way). */
  self?: boolean;
}

export interface CalendarEvent {
  id: string;
  title: string;
  /** ISO 8601 with UTC offset, e.g. 2026-11-25T09:30:00.000+05:30 */
  start: string;
  end: string;
  description?: string;
  location?: string;
  attendees: Attendee[];
}

export interface EventsResponse {
  events: CalendarEvent[];
}

export interface EventResponse {
  event: CalendarEvent;
}

/** Body of POST /api/events (all fields) and PATCH /api/events/:id (any subset): the user's own edits. */
export interface EventFields {
  title: string;
  /** ISO 8601 with offset */
  start: string;
  end: string;
  description?: string;
  location?: string;
}

export interface ApiError {
  error: string;
}

// ---- Session ----

export interface SessionInfo {
  mode: "demo" | "google";
  user: { name: string; email: string };
  timeZone: string;
}

export interface SessionResponse {
  /** null when the visitor hasn't started the demo or signed in. */
  session: SessionInfo | null;
  /** Whether "Sign in with Google" is set up on this server. */
  googleEnabled: boolean;
}

// ---- AI chat ----

export type ChatRole = "user" | "model";

export interface ChatMessage {
  role: ChatRole;
  text: string;
}

export interface ChatRequest {
  /** The whole conversation so far, oldest first; the last message is the user's. */
  messages: ChatMessage[];
  /** IANA time zone of the user's browser, e.g. "Asia/Kolkata". */
  timeZone: string;
}

/** One Server-Sent Event from POST /api/chat. */
export type ChatStreamEvent =
  | { type: "status"; text: string } // what the assistant is doing, e.g. "Checking availability…"
  | { type: "text"; text: string } // the next piece of the reply
  | { type: "proposal"; proposal: Proposal } // a change waiting for the user's Confirm
  | { type: "done" }
  | { type: "error"; message: string };

// ---- Daily briefing (computed by code, no AI call) ----

export interface BriefingEntry {
  id: string;
  title: string;
  /** ISO 8601 with offset, in the user's time zone */
  start: string;
  end: string;
}

export interface Briefing {
  /** The day described: today, or the next working day once today's working hours are over. */
  date: string;
  label: string; // "Today", "Tomorrow" or a weekday
  meetingCount: number;
  meetingMinutes: number;
  focusMinutes: number;
  freeMinutes: number;
  longestFree: { start: string; end: string } | null;
  streaks: { start: string; end: string; titles: string[] }[];
  noAgenda: BriefingEntry[];
  /** Double bookings in the next 7 days. */
  conflicts: { a: BriefingEntry; b: BriefingEntry; start: string; end: string }[];
  /** Invitations in the next 7 days the user hasn't answered. */
  pendingInvites: BriefingEntry[];
}

export interface BriefingResponse {
  briefing: Briefing;
}

// ---- Weekly insights (computed by code, no AI call) ----

export type EventCategoryName = "team" | "oneOnOne" | "external" | "focus" | "interview";

export interface Insights {
  /** Monday of the week described, YYYY-MM-DD. */
  weekStart: string;
  days: { date: string; meetingMinutes: number; focusMinutes: number; freeMinutes: number; workingMinutes: number }[];
  meetingCount: number;
  meetingMinutes: number;
  focusMinutes: number;
  /** The weekly focus goal the focus tile is measured against. */
  focusGoalMinutes: number;
  freeMinutes: number;
  workingMinutes: number;
  byCategory: Record<EventCategoryName, number>;
  backToBackRuns: number;
  deepWorkBlocks: number;
  busiestDay: string | null;
}

export interface InsightsResponse {
  insights: Insights;
}

// ---- Proposals: every change the AI suggests waits for the user's confirmation ----

export type ProposalAction = "create" | "update" | "delete" | "rsvp";
export type RsvpResponse = "accepted" | "declined" | "tentative";
export type ProposalStatus = "pending" | "confirmed" | "cancelled" | "expired" | "failed";

export interface Proposal {
  /** Random ID, also the idempotency key: confirming twice still changes the calendar once. */
  id: string;
  action: ProposalAction;
  status: ProposalStatus;
  title: string;
  /** ISO 8601 with offset: the event as it will be (for delete: as it is). */
  start: string;
  end: string;
  /** For updates: when the event was before the change. */
  previous?: { start: string; end: string };
  attendees: string[];
  location?: string;
  description?: string;
  /** Problems the user should know about before confirming, e.g. "Overlaps Sprint planning". */
  warnings: string[];
  /** For rsvp proposals: the reply that will be sent. */
  response?: RsvpResponse;
  /** ISO time after which the proposal can no longer be confirmed. */
  expiresAt: string;
}

export interface ProposalResponse {
  proposal: Proposal;
}

/**
 * Body of POST /api/proposals/:id/revise: the user's changes to a pending card before confirming.
 * Omitted fields keep the proposal's values. The reply is a new proposal that replaces the old one.
 */
export interface ProposalEdit {
  title?: string;
  /** YYYY-MM-DD in timeZone */
  date?: string;
  /** HH:mm in timeZone */
  start?: string;
  durationMinutes?: number;
  timeZone: string;
}
