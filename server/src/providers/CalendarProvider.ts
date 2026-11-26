import type { Attendee, CalendarEvent, RsvpResponse } from "@calendar-ai/shared";
import type { Interval } from "../engine/index.js";

export interface TimeRange {
  start: Date;
  end: Date;
}

export interface NewEvent {
  title: string;
  start: string; // ISO 8601 with offset
  end: string;
  attendees: Attendee[]; // other people; the provider adds the user
  description?: string;
  location?: string;
}

export type EventChanges = Partial<Pick<CalendarEvent, "title" | "start" | "end" | "description" | "location">>;

// Everything the app needs from a calendar backend. DemoCalendarProvider and (from Phase 4)
// GoogleCalendarProvider implement it; the rest of the server never knows which one it's using.
// Write methods are only ever called by a confirmed proposal (see proposals.ts), never by the AI directly.
export interface CalendarProvider {
  /** The signed-in user. */
  readonly self: Attendee;

  /** Events that overlap the range, sorted by start time. */
  listEvents(range: TimeRange): Promise<CalendarEvent[]>;

  /** People whose name or email matches the query, e.g. "priya". */
  findPeople(query: string): Promise<Attendee[]>;

  /**
   * Busy time of other people, like Google's free/busy API. An email that's missing from the
   * result has unknown availability (e.g. their calendar isn't shared).
   */
  getBusy(emails: string[], range: TimeRange): Promise<Map<string, Interval[]>>;

  /** One event by ID, or undefined if it doesn't exist. */
  getEvent(id: string): Promise<CalendarEvent | undefined>;

  createEvent(event: NewEvent): Promise<CalendarEvent>;

  /** Throws if the event doesn't exist. */
  updateEvent(id: string, changes: EventChanges): Promise<CalendarEvent>;

  /** Throws if the event doesn't exist. */
  deleteEvent(id: string): Promise<void>;

  /** Answers an invitation as the user. Throws if the user isn't on the guest list. */
  respond(id: string, response: RsvpResponse): Promise<CalendarEvent>;
}
