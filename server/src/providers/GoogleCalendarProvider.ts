import type { Attendee, CalendarEvent, ResponseStatus, RsvpResponse } from "@calendar-ai/shared";
import { type auth, calendar, type calendar_v3 } from "@googleapis/calendar";
import type { Interval } from "../engine/index.js";
import type { CalendarProvider, EventChanges, NewEvent, TimeRange } from "./CalendarProvider.js";

export type OAuthClient = InstanceType<typeof auth.OAuth2>;
/** The parts of the Calendar API this provider uses (lets tests pass a fake). */
export type CalendarApi = Pick<calendar_v3.Calendar, "events" | "freebusy">;

/** The user's Google sign-in no longer works (revoked or expired); they need to sign in again. */
export class CalendarAuthError extends Error {}

const PRIMARY = "primary";
const PEOPLE_CACHE_MS = 5 * 60_000;

/**
 * Google's event → ours. Returns null for events the app doesn't show: cancelled ones, and
 * all-day events (the time grid has no all-day row yet).
 */
export function fromGoogleEvent(event: calendar_v3.Schema$Event): CalendarEvent | null {
  if (event.status === "cancelled" || !event.id || !event.start?.dateTime || !event.end?.dateTime) return null;
  return {
    id: event.id,
    title: event.summary?.trim() || "(No title)",
    start: event.start.dateTime,
    end: event.end.dateTime,
    description: event.description ?? undefined,
    location: event.location ?? undefined,
    attendees: (event.attendees ?? [])
      .filter((a) => a.email && !a.resource) // meeting rooms aren't people
      .map((a) => ({
        email: a.email!.toLowerCase(),
        name: a.displayName ?? undefined,
        responseStatus: (a.responseStatus as ResponseStatus | null) ?? undefined,
        self: a.self ?? undefined,
      })),
  };
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; code?: number | string; response?: { status?: number } };
  return e.response?.status ?? e.status ?? (typeof e.code === "number" ? e.code : undefined);
}

/** The user's real Google Calendar (their primary calendar), through the Calendar API v3. */
export class GoogleCalendarProvider implements CalendarProvider {
  readonly self: Attendee;
  private people?: { at: number; list: Attendee[] };

  constructor(
    private readonly api: CalendarApi,
    self: { email: string; name?: string },
    private readonly now: () => number = Date.now,
  ) {
    this.self = { email: self.email.toLowerCase(), name: self.name, self: true };
  }

  static connect(client: OAuthClient, self: { email: string; name?: string }): GoogleCalendarProvider {
    return new GoogleCalendarProvider(calendar({ version: "v3", auth: client }), self);
  }

  async listEvents({ start, end }: TimeRange): Promise<CalendarEvent[]> {
    const events: CalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const { data } = await this.call(() =>
        this.api.events.list({
          calendarId: PRIMARY,
          timeMin: start.toISOString(),
          timeMax: end.toISOString(),
          singleEvents: true, // expand recurring events into their occurrences
          orderBy: "startTime",
          maxResults: 250,
          pageToken,
        }),
      );
      for (const item of data.items ?? []) {
        const event = fromGoogleEvent(item);
        if (event) events.push(event);
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken && events.length < 1000);
    return events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  }

  /**
   * An email is taken as-is. A name is matched against people the user recently met with,
   * which needs no contacts permission.
   */
  async findPeople(query: string): Promise<Attendee[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) return [{ email: q }];
    return (await this.knownPeople()).filter((p) => {
      const name = (p.name ?? "").toLowerCase();
      return p.email.startsWith(q) || name.startsWith(q) || name.split(/\s+/).some((word) => word.startsWith(q));
    });
  }

  async getBusy(emails: string[], { start, end }: TimeRange): Promise<Map<string, Interval[]>> {
    const result = new Map<string, Interval[]>();
    if (emails.length === 0) return result;
    const { data } = await this.call(() =>
      this.api.freebusy.query({
        requestBody: { timeMin: start.toISOString(), timeMax: end.toISOString(), items: emails.map((id) => ({ id })) },
      }),
    );
    for (const email of emails) {
      const entry = data.calendars?.[email];
      // Errors (e.g. "notFound") mean their calendar isn't visible to us: availability unknown.
      if (!entry || (entry.errors?.length ?? 0) > 0) continue;
      result.set(
        email,
        (entry.busy ?? []).filter((b) => b.start && b.end).map((b) => ({ start: Date.parse(b.start!), end: Date.parse(b.end!) })),
      );
    }
    return result;
  }

  async getEvent(id: string): Promise<CalendarEvent | undefined> {
    try {
      const { data } = await this.call(() => this.api.events.get({ calendarId: PRIMARY, eventId: id }));
      return fromGoogleEvent(data) ?? undefined;
    } catch (err) {
      if (statusOf(err) === 404 || statusOf(err) === 410) return undefined;
      throw err;
    }
  }

  async createEvent(input: NewEvent): Promise<CalendarEvent> {
    const { data } = await this.call(() =>
      this.api.events.insert({
        calendarId: PRIMARY,
        sendUpdates: input.attendees.length > 0 ? "all" : "none", // invitations go out on confirm
        requestBody: {
          summary: input.title,
          description: input.description,
          location: input.location,
          start: { dateTime: input.start },
          end: { dateTime: input.end },
          attendees: input.attendees.map((a) => ({ email: a.email, displayName: a.name })),
        },
      }),
    );
    return this.mapped(data);
  }

  async updateEvent(id: string, changes: EventChanges): Promise<CalendarEvent> {
    const { data } = await this.call(() =>
      this.api.events.patch({
        calendarId: PRIMARY,
        eventId: id,
        sendUpdates: "all", // attendees hear about the new time (Google skips events without guests)
        requestBody: {
          summary: changes.title,
          description: changes.description,
          location: changes.location,
          start: changes.start ? { dateTime: changes.start } : undefined,
          end: changes.end ? { dateTime: changes.end } : undefined,
        },
      }),
    );
    return this.mapped(data);
  }

  async deleteEvent(id: string): Promise<void> {
    await this.call(() => this.api.events.delete({ calendarId: PRIMARY, eventId: id, sendUpdates: "all" }));
  }

  async respond(id: string, response: RsvpResponse): Promise<CalendarEvent> {
    const { data } = await this.call(() => this.api.events.get({ calendarId: PRIMARY, eventId: id }));
    const attendees = data.attendees ?? [];
    if (!attendees.some((a) => a.self)) throw new Error("You're not a guest of this event");
    // Guests change only their own entry; the organizer sees the reply on the event.
    const { data: updated } = await this.call(() =>
      this.api.events.patch({
        calendarId: PRIMARY,
        eventId: id,
        sendUpdates: "none",
        requestBody: { attendees: attendees.map((a) => (a.self ? { ...a, responseStatus: response } : a)) },
      }),
    );
    return this.mapped(updated);
  }

  private mapped(data: calendar_v3.Schema$Event): CalendarEvent {
    const event = fromGoogleEvent(data);
    if (!event) throw new Error("Google returned an event this app can't show");
    this.people = undefined; // attendees may have changed
    return event;
  }

  /** Everyone the user met with in the last 60 days or will meet in the next 30, cached briefly. */
  private async knownPeople(): Promise<Attendee[]> {
    if (this.people && this.now() - this.people.at < PEOPLE_CACHE_MS) return this.people.list;
    const day = 86_400_000;
    const events = await this.listEvents({ start: new Date(this.now() - 60 * day), end: new Date(this.now() + 30 * day) });
    const byEmail = new Map<string, Attendee>();
    for (const a of events.flatMap((e) => e.attendees)) {
      if (a.self || a.email === this.self.email) continue;
      const known = byEmail.get(a.email);
      if (!known || (!known.name && a.name)) byEmail.set(a.email, { email: a.email, name: a.name });
    }
    this.people = { at: this.now(), list: [...byEmail.values()] };
    return this.people.list;
  }

  /** Runs an API call, turning a dead sign-in into CalendarAuthError. */
  private async call<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (statusOf(err) === 401 || message.includes("invalid_grant")) throw new CalendarAuthError(message);
      throw err;
    }
  }
}
