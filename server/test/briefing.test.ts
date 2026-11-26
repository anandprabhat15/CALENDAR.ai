import type { Proposal } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { type ToolContext, tools } from "../src/agent/tools.js";
import { buildBriefing } from "../src/briefing.js";
import { DEFAULT_WORKING_HOURS, analyzeDay, backToBackStreaks, briefingDay } from "../src/engine/index.js";
import { ProposalStore } from "../src/proposals.js";
import { DemoCalendarProvider } from "../src/providers/DemoCalendarProvider.js";

const IST = "Asia/Kolkata";
const local = (iso: string) => DateTime.fromISO(iso, { zone: IST });
const hhmm = (iso: string) => DateTime.fromISO(iso, { zone: IST }).toFormat("ccc HH:mm");

function context(nowIso: string) {
  const now = local(nowIso);
  const shown: Proposal[] = [];
  const ctx: ToolContext = {
    provider: new DemoCalendarProvider(IST, now),
    proposals: new ProposalStore(() => now.toMillis()),
    timeZone: IST,
    now,
    onProposal: (p) => shown.push(p),
  };
  return { ctx, shown, now };
}

const tool = (name: string) => tools.find((t) => t.name === name)!;

describe("day analysis", () => {
  it("finds Wednesday's back-to-back run, its clash and the meetings without an agenda", async () => {
    const { ctx } = context("2026-11-23T08:00"); // Monday of the demo week
    const wednesday = local("2026-11-25T00:00");
    const events = await ctx.provider.listEvents({ start: wednesday.toJSDate(), end: wednesday.plus({ days: 1 }).toJSDate() });
    const day = analyzeDay(events, wednesday, DEFAULT_WORKING_HOURS);

    expect(day.overlaps.map((o) => [o.a.title, o.b.title])).toEqual([["Interview: Senior SDE", "Vendor demo: analytics tool"]]);
    expect(day.streaks.map((s) => s.events.map((e) => e.title))).toEqual([
      ["Interview: Senior SDE", "Vendor demo: analytics tool", "Design critique"],
    ]);
    // The 15-minute standup is a check-in, not a meeting that needs an agenda.
    expect(day.noAgenda.map((e) => e.title)).toEqual(["Interview: Senior SDE", "Design critique"]);
    expect(day.meetingMinutes).toBe(15 + 30 + 150); // overlapping time is counted once
  });

  it("needs three meetings in a row before calling it back-to-back", async () => {
    const { ctx } = context("2026-11-23T08:00");
    const monday = local("2026-11-23T00:00");
    const events = await ctx.provider.listEvents({ start: monday.toJSDate(), end: monday.plus({ days: 1 }).toJSDate() });
    expect(backToBackStreaks(events)).toEqual([]);
  });

  it("briefs on tomorrow once today's working hours are over, skipping weekends", () => {
    expect(briefingDay(local("2026-11-26T11:00"), DEFAULT_WORKING_HOURS).toISODate()).toBe("2026-11-26");
    expect(briefingDay(local("2026-11-26T19:00"), DEFAULT_WORKING_HOURS).toISODate()).toBe("2026-11-27");
    expect(briefingDay(local("2026-11-27T19:00"), DEFAULT_WORKING_HOURS).toISODate()).toBe("2026-11-30"); // Friday evening → Monday
  });
});

describe("briefing", () => {
  it("summarises Thursday and flags next week's clash and unanswered invitations", async () => {
    const { ctx, now } = context("2026-11-26T08:00");
    const briefing = await buildBriefing(ctx.provider, now);
    expect(briefing.label).toBe("Today");
    expect(briefing.meetingCount).toBe(4); // standup, lunch, all-hands, product review
    expect(briefing.pendingInvites.map((e) => e.title)).toEqual(["Quarterly all-hands", "Partner sync: Acme"]);
    expect(briefing.conflicts.map((c) => `${c.a.title} × ${c.b.title} @ ${hhmm(c.start)}`)).toEqual([
      "Sprint planning × Partner sync: Acme @ Tue 14:30",
    ]);
  });
});

describe("conflict fixes and RSVP", () => {
  it("suggests declining an unanswered invitation rather than moving sprint planning", async () => {
    const { ctx } = context("2026-11-26T08:00");
    const result = await tool("suggest_conflict_fixes").execute({ start_date: "2026-11-26", end_date: "2026-12-04" }, ctx);
    expect(result.fixes).toEqual([
      expect.objectContaining({ suggestion: "decline_invitation", event: expect.objectContaining({ title: "Partner sync: Acme" }), keep: "Sprint planning" }),
    ]);
  });

  it("suggests moving the meeting with fewer people, to times that suit everyone in it", async () => {
    const { ctx } = context("2026-11-23T08:00"); // Monday, so Wednesday's clash is still ahead
    const result = await tool("suggest_conflict_fixes").execute({ start_date: "2026-11-25", end_date: "2026-11-25" }, ctx);
    const [fix] = result.fixes as { suggestion: string; event: { title: string }; keep: string; options: { day: string; start: string }[] }[];
    expect(fix.suggestion).toBe("move");
    expect(fix.event.title).toBe("Interview: Senior SDE"); // 1 other person vs the vendor demo's 1: earlier one gives way on a tie
    expect(fix.options.length).toBeGreaterThan(0);
    // Arjun (the interviewer) is busy Tue 11:00–12:30 and Fri 10:00–12:00; no option may land there.
    for (const o of fix.options) expect(`${o.day} ${o.start}`).not.toMatch(/Friday 1[01]:/);
  });

  it("puts an RSVP on a card and only answers once confirmed", async () => {
    const { ctx, shown } = context("2026-11-26T08:00");
    const week = { start: local("2026-11-26T00:00").toJSDate(), end: local("2026-11-27T00:00").toJSDate() };
    const [allHands] = (await ctx.provider.listEvents(week)).filter((e) => e.title === "Quarterly all-hands");

    await tool("propose_rsvp").execute({ event_id: allHands.id, response: "accepted" }, ctx);
    expect(shown[0]).toMatchObject({ action: "rsvp", response: "accepted", warnings: [] });
    expect((await ctx.provider.getEvent(allHands.id))!.attendees.find((a) => a.self)?.responseStatus).toBe("needsAction");

    await ctx.proposals.confirm(shown[0].id);
    expect((await ctx.provider.getEvent(allHands.id))!.attendees.find((a) => a.self)?.responseStatus).toBe("accepted");
  });

  it("warns when accepting an invitation that clashes", async () => {
    const { ctx, shown } = context("2026-11-26T08:00");
    const tuesday = { start: local("2026-12-01T00:00").toJSDate(), end: local("2026-12-02T00:00").toJSDate() };
    const [partnerSync] = (await ctx.provider.listEvents(tuesday)).filter((e) => e.title === "Partner sync: Acme");
    await tool("propose_rsvp").execute({ event_id: partnerSync.id, response: "accepted" }, ctx);
    expect(shown[0].warnings).toEqual(['Overlaps "Sprint planning" (14:00–15:00)']);
  });
});
