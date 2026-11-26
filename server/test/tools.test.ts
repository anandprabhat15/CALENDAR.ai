import type { Proposal } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { type ToolContext, tools } from "../src/agent/tools.js";
import { ProposalStore } from "../src/proposals.js";
import { DemoCalendarProvider } from "../src/providers/DemoCalendarProvider.js";

const IST = "Asia/Kolkata";
// Wednesday of the demo's first week; the second week is 30 Nov – 4 Dec.
const now = DateTime.fromISO("2026-11-25T12:00", { zone: IST });

/** A fresh demo calendar and proposal store, plus the proposals shown to the user. */
function makeContext() {
  const shown: Proposal[] = [];
  const ctx: ToolContext = {
    provider: new DemoCalendarProvider(IST, now),
    proposals: new ProposalStore(() => now.toMillis()),
    timeZone: IST,
    now,
    onProposal: (p) => shown.push(p),
  };
  return { ctx, shown };
}

const { ctx } = makeContext();

function tool(name: string) {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
}

const nextWeek = { start_date: "2026-11-30", end_date: "2026-12-04" };

describe("tool schemas", () => {
  it("only require what the model must provide", () => {
    expect(tool("find_free_slots").parameters.required).toEqual(["start_date", "end_date", "duration_minutes"]);
    expect(tool("find_free_slots").parameters).not.toHaveProperty("$schema");
  });

  it("reject invalid arguments with a readable error instead of running", async () => {
    const result = await tool("find_free_slots").execute({ ...nextWeek, duration_minutes: "half an hour" }, ctx);
    expect(result.error).toMatch(/Invalid arguments/);
  });
});

describe("find_free_slots", () => {
  it("finds times when the user, Priya and Rahul are all free, best first", async () => {
    const result = await tool("find_free_slots").execute({ ...nextWeek, duration_minutes: 30, attendees: ["Priya", "rahul"] }, ctx);
    expect(result.attendees).toEqual(["Priya Sharma", "Rahul Verma"]);
    const options = result.options as { day: string; start: string; reasons: string[] }[];
    expect(options.map((o) => `${o.day} ${o.start}`)).toEqual(["Monday 10:00", "Tuesday 10:00", "Wednesday 11:00"]);
    expect(options[0].reasons).toContain("free time before and after");
  });

  it("never offers time when an attendee is privately busy", async () => {
    // Rahul is busy Monday 15:00–16:30 in meetings the user isn't in.
    const result = await tool("find_free_slots").execute(
      { start_date: "2026-11-30", end_date: "2026-11-30", duration_minutes: 30, attendees: ["Rahul"], earliest: "15:00", latest: "17:00" },
      ctx,
    );
    const options = result.options as { start: string }[];
    expect(options.map((o) => o.start)).toEqual(["16:30"]);
  });

  it("asks instead of guessing unknown or ambiguous names", async () => {
    const unknown = await tool("find_free_slots").execute({ ...nextWeek, duration_minutes: 30, attendees: ["Zoe"] }, ctx);
    expect(unknown.error).toMatch(/No one matches "Zoe"/);
    const ambiguous = await tool("find_free_slots").execute({ ...nextWeek, duration_minutes: 30, attendees: ["a"] }, ctx);
    expect(ambiguous.error).toMatch(/ambiguous/);
    expect(ambiguous.candidates).toHaveLength(2);
  });

  it("refuses ranges that are entirely in the past", async () => {
    const result = await tool("find_free_slots").execute({ start_date: "2026-11-23", end_date: "2026-11-24", duration_minutes: 30 }, ctx);
    expect(result.error).toMatch(/past/);
  });
});

describe("list_events and check_conflicts", () => {
  it("lists a day's events in local time without the user as an attendee", async () => {
    const result = await tool("list_events").execute({ start_date: "2026-11-25", end_date: "2026-11-25" }, ctx);
    const events = result.events as { title: string; start: string; attendees: string[] }[];
    expect(events.map((e) => `${e.start} ${e.title}`)).toContain("13:00 Interview: Senior SDE");
    expect(events.every((e) => !e.attendees.includes("You"))).toBe(true);
  });

  it("reports the Wednesday double booking", async () => {
    const result = await tool("check_conflicts").execute({ start_date: "2026-11-23", end_date: "2026-11-27" }, ctx);
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        events: [
          expect.objectContaining({ title: "Interview: Senior SDE" }),
          expect.objectContaining({ title: "Vendor demo: analytics tool" }),
        ],
        overlap: expect.objectContaining({ day: "Wednesday", start: "13:30", end: "14:00" }),
      }),
    ]);
  });
});

describe("proposal tools", () => {
  const monday = { start: new Date("2026-11-29T18:30:00Z"), end: new Date("2026-11-30T18:30:00Z") }; // Mon 30 Nov, IST

  it("propose_create_event shows a card but changes nothing until confirmed", async () => {
    const { ctx, shown } = makeContext();
    const before = await ctx.provider.listEvents(monday);

    const result = await tool("propose_create_event").execute(
      { title: "Roadmap sync", date: "2026-11-30", start: "10:00", duration_minutes: 30, attendees: ["Priya", "Rahul"] },
      ctx,
    );
    expect(result.status).toBe("awaiting_user_confirmation");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ action: "create", title: "Roadmap sync", attendees: ["Priya Sharma", "Rahul Verma"], warnings: [] });
    expect(await ctx.provider.listEvents(monday)).toHaveLength(before.length); // nothing written yet

    await ctx.proposals.confirm(shown[0].id);
    const after = await ctx.provider.listEvents(monday);
    expect(after.map((e) => e.title)).toContain("Roadmap sync");
  });

  it("warns about clashes, busy attendees and out-of-hours times", async () => {
    const { ctx, shown } = makeContext();
    // Monday 30 Nov 15:00: Rahul is privately busy. 17:45–18:15 runs past working hours.
    await tool("propose_create_event").execute({ title: "Late chat", date: "2026-11-30", start: "17:45", duration_minutes: 30, attendees: ["Rahul"] }, ctx);
    await tool("propose_create_event").execute({ title: "Clash", date: "2026-11-30", start: "11:00", duration_minutes: 30, attendees: ["Rahul"] }, ctx);
    await tool("propose_create_event").execute({ title: "Busy", date: "2026-11-30", start: "15:00", duration_minutes: 30, attendees: ["Rahul"] }, ctx);
    expect(shown[0].warnings).toEqual(["Outside working hours (09:00–18:00, Mon–Fri)"]);
    expect(shown[1].warnings).toEqual(['Overlaps "1:1 Priya" (11:00–11:30)']);
    expect(shown[2].warnings).toEqual(["Rahul Verma is busy then"]);
  });

  it("propose_update_event moves an event only after confirmation, without clashing with itself", async () => {
    const { ctx, shown } = makeContext();
    const [oneOnOne] = (await ctx.provider.listEvents(monday)).filter((e) => e.title === "1:1 Priya");

    await tool("propose_update_event").execute({ event_id: oneOnOne.id, start: "11:15" }, ctx);
    expect(shown[0]).toMatchObject({ action: "update", previous: { start: oneOnOne.start, end: oneOnOne.end }, warnings: [] });
    expect((await ctx.provider.getEvent(oneOnOne.id))?.start).toBe(oneOnOne.start);

    await ctx.proposals.confirm(shown[0].id);
    const moved = await ctx.provider.getEvent(oneOnOne.id);
    expect(DateTime.fromISO(moved!.start, { zone: IST }).toFormat("HH:mm")).toBe("11:15");
    expect(DateTime.fromISO(moved!.end, { zone: IST }).toFormat("HH:mm")).toBe("11:45"); // length kept
  });

  it("propose_delete_event removes the event only after confirmation", async () => {
    const { ctx, shown } = makeContext();
    const [wrapUp] = (await ctx.provider.listEvents({ start: new Date("2026-12-03T18:30:00Z"), end: new Date("2026-12-04T18:30:00Z") })).filter(
      (e) => e.title === "Weekly wrap-up",
    );
    await tool("propose_delete_event").execute({ event_id: wrapUp.id }, ctx);
    expect(shown[0].warnings).toEqual(["Also removes it for 3 other attendees"]);
    expect(await ctx.provider.getEvent(wrapUp.id)).toBeDefined();

    await ctx.proposals.confirm(shown[0].id);
    expect(await ctx.provider.getEvent(wrapUp.id)).toBeUndefined();
  });

  it("lets the user edit a card before confirming: new card, fresh warnings, old one retired", async () => {
    const { ctx, shown } = makeContext();
    await tool("propose_create_event").execute(
      { title: "Roadmap sync", date: "2026-11-30", start: "10:00", duration_minutes: 30, attendees: ["Rahul"] },
      ctx,
    );
    const original = shown[0];
    expect(original.warnings).toEqual([]);

    // Move it into Rahul's private meeting (Mon 15:00–16:30) and rename it.
    const revised = await ctx.proposals.revise(original.id, { title: "Roadmap deep dive", start: "15:00", durationMinutes: 60, timeZone: IST });
    expect(revised.id).not.toBe(original.id);
    expect(revised).toMatchObject({ title: "Roadmap deep dive", status: "pending", warnings: ["Rahul Verma is busy then"] });
    expect(DateTime.fromISO(revised.end, { zone: IST }).toFormat("HH:mm")).toBe("16:00");
    expect(ctx.proposals.get(original.id)?.status).toBe("cancelled");
    await expect(ctx.proposals.confirm(original.id)).rejects.toMatchObject({ status: 409 });

    await ctx.proposals.confirm(revised.id);
    const titles = (await ctx.provider.listEvents(monday)).map((e) => e.title);
    expect(titles).toContain("Roadmap deep dive");
    expect(titles).not.toContain("Roadmap sync");
  });

  it("re-checks edits to a move, and rejects edits into the past", async () => {
    const { ctx, shown } = makeContext();
    const [oneOnOne] = (await ctx.provider.listEvents(monday)).filter((e) => e.title === "1:1 Priya");
    await tool("propose_update_event").execute({ event_id: oneOnOne.id, start: "11:15" }, ctx);

    const revised = await ctx.proposals.revise(shown[0].id, { start: "09:30", timeZone: IST });
    // Priya is in the standup too, so both problems are reported.
    expect(revised.warnings).toEqual(['Overlaps "Daily standup" (09:30–09:45)', "Priya Sharma is busy then"]);
    expect(revised.previous).toEqual({ start: oneOnOne.start, end: oneOnOne.end });

    await expect(ctx.proposals.revise(revised.id, { date: "2026-11-20", timeZone: IST })).rejects.toMatchObject({ status: 400 });
    expect(ctx.proposals.get(revised.id)?.status).toBe("pending"); // a rejected edit leaves the card as it was
  });

  it("refuses unknown event ids and past times instead of guessing", async () => {
    const { ctx, shown } = makeContext();
    expect((await tool("propose_update_event").execute({ event_id: "made-up", start: "10:00" }, ctx)).error).toMatch(/No event/);
    expect((await tool("propose_create_event").execute({ title: "Old", date: "2026-11-24", start: "10:00", duration_minutes: 30 }, ctx)).error).toMatch(/past/);
    expect(shown).toHaveLength(0);
  });
});
