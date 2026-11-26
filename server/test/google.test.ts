import type { calendar_v3 } from "@googleapis/calendar";
import { describe, expect, it, vi } from "vitest";
import { type CalendarApi, CalendarAuthError, GoogleCalendarProvider, fromGoogleEvent } from "../src/providers/GoogleCalendarProvider.js";

const me = { email: "Anand@Example.com", name: "Anand" };
const week = { start: new Date("2026-11-30T00:00:00Z"), end: new Date("2026-12-05T00:00:00Z") };

function gEvent(overrides: Partial<calendar_v3.Schema$Event> = {}): calendar_v3.Schema$Event {
  return {
    id: "e1",
    status: "confirmed",
    summary: "Roadmap sync",
    start: { dateTime: "2026-11-30T10:00:00+05:30" },
    end: { dateTime: "2026-11-30T10:30:00+05:30" },
    ...overrides,
  };
}

/** A stand-in for the Calendar API: each method is a mock returning { data }. */
function fakeApi(handlers: Partial<Record<"list" | "get" | "insert" | "patch" | "delete" | "query", (params: any) => unknown>>) {
  const reply = (name: keyof typeof handlers) =>
    vi.fn(async (params: unknown) => {
      const handler = handlers[name];
      if (!handler) throw new Error(`unexpected call: ${name}`);
      return { data: await handler(params) };
    });
  const api = {
    events: { list: reply("list"), get: reply("get"), insert: reply("insert"), patch: reply("patch"), delete: reply("delete") },
    freebusy: { query: reply("query") },
  };
  return { api, provider: new GoogleCalendarProvider(api as unknown as CalendarApi, me, () => Date.parse("2026-11-26T12:00:00Z")) };
}

describe("fromGoogleEvent", () => {
  it("maps a timed event, lower-casing emails and dropping meeting rooms", () => {
    const event = fromGoogleEvent(
      gEvent({
        attendees: [
          { email: "Anand@Example.com", self: true, responseStatus: "accepted" },
          { email: "Priya@Example.com", displayName: "Priya", responseStatus: "tentative" },
          { email: "room-4@resource.calendar.google.com", resource: true },
        ],
      }),
    );
    expect(event).toEqual({
      id: "e1",
      title: "Roadmap sync",
      start: "2026-11-30T10:00:00+05:30",
      end: "2026-11-30T10:30:00+05:30",
      description: undefined,
      location: undefined,
      attendees: [
        { email: "anand@example.com", name: undefined, responseStatus: "accepted", self: true },
        { email: "priya@example.com", name: "Priya", responseStatus: "tentative", self: undefined },
      ],
    });
  });

  it("skips cancelled and all-day events, and names untitled ones", () => {
    expect(fromGoogleEvent(gEvent({ status: "cancelled" }))).toBeNull();
    expect(fromGoogleEvent(gEvent({ start: { date: "2026-11-30" }, end: { date: "2026-12-01" } }))).toBeNull();
    expect(fromGoogleEvent(gEvent({ summary: "  " }))?.title).toBe("(No title)");
  });
});

describe("GoogleCalendarProvider", () => {
  it("lists the primary calendar across pages, expanding recurring events", async () => {
    const { api, provider } = fakeApi({
      list: (p) =>
        p.pageToken
          ? { items: [gEvent({ id: "e2", start: { dateTime: "2026-11-30T09:00:00+05:30" } })] }
          : { items: [gEvent(), gEvent({ id: "gone", status: "cancelled" })], nextPageToken: "page2" },
    });
    const events = await provider.listEvents(week);
    expect(events.map((e) => e.id)).toEqual(["e2", "e1"]); // sorted by start
    expect(api.events.list).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "primary", singleEvents: true }));
  });

  it("finds people by exact email, or by name among recent attendees", async () => {
    const { provider } = fakeApi({
      list: () => ({
        items: [
          gEvent({ attendees: [{ email: "anand@example.com", self: true }, { email: "priya@example.com", displayName: "Priya Sharma" }] }),
          gEvent({ id: "e2", attendees: [{ email: "rahul@example.com", displayName: "Rahul Verma" }, { email: "priya@example.com" }] }),
        ],
      }),
    });
    expect(await provider.findPeople("Meera@Example.com")).toEqual([{ email: "meera@example.com" }]);
    expect(await provider.findPeople("priya")).toEqual([{ email: "priya@example.com", name: "Priya Sharma" }]);
    expect(await provider.findPeople("verma")).toEqual([{ email: "rahul@example.com", name: "Rahul Verma" }]);
    expect(await provider.findPeople("anand")).toEqual([]); // never yourself
  });

  it("reads free/busy, treating calendars it can't see as unknown", async () => {
    const { provider } = fakeApi({
      query: () => ({
        calendars: {
          "priya@example.com": { busy: [{ start: "2026-11-30T05:00:00Z", end: "2026-11-30T06:00:00Z" }] },
          "outsider@other.com": { errors: [{ reason: "notFound" }] },
        },
      }),
    });
    const busy = await provider.getBusy(["priya@example.com", "outsider@other.com"], week);
    expect(busy.get("priya@example.com")).toEqual([{ start: Date.parse("2026-11-30T05:00:00Z"), end: Date.parse("2026-11-30T06:00:00Z") }]);
    expect(busy.has("outsider@other.com")).toBe(false);
  });

  it("returns undefined for a deleted event instead of failing", async () => {
    const { provider } = fakeApi({
      get: () => {
        throw Object.assign(new Error("Not Found"), { response: { status: 404 } });
      },
    });
    expect(await provider.getEvent("missing")).toBeUndefined();
  });

  it("turns a revoked sign-in into CalendarAuthError", async () => {
    const { provider } = fakeApi({
      list: () => {
        throw new Error("invalid_grant: Token has been expired or revoked.");
      },
    });
    await expect(provider.listEvents(week)).rejects.toBeInstanceOf(CalendarAuthError);
  });

  it("sends invitations only when the new event has guests", async () => {
    const { api, provider } = fakeApi({ insert: (p) => gEvent({ summary: p.requestBody.summary }) });
    const base = { title: "Solo focus", start: "2026-11-30T10:00:00+05:30", end: "2026-11-30T11:00:00+05:30" };
    await provider.createEvent({ ...base, attendees: [] });
    await provider.createEvent({ ...base, title: "Sync", attendees: [{ email: "priya@example.com", name: "Priya" }] });
    expect(api.events.insert.mock.calls.map(([p]) => (p as { sendUpdates: string }).sendUpdates)).toEqual(["none", "all"]);
  });
});
