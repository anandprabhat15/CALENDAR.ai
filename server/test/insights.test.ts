import type { Proposal } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { type ToolContext, tools } from "../src/agent/tools.js";
import { DEFAULT_WORKING_HOURS, planFocusBlocks } from "../src/engine/index.js";
import { buildInsights, eventsByDay } from "../src/insights.js";
import { ProposalStore } from "../src/proposals.js";
import { DemoCalendarProvider } from "../src/providers/DemoCalendarProvider.js";

const IST = "Asia/Kolkata";
const local = (iso: string) => DateTime.fromISO(iso, { zone: IST });
const clock = (iso: string) => local(iso).toFormat("ccc HH:mm");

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

describe("weekly insights", () => {
  it("measures where the demo week goes", async () => {
    const { ctx } = context("2026-11-23T08:00");
    const insights = await buildInsights(ctx.provider, local("2026-11-25T12:00"));
    expect(insights.weekStart).toBe("2026-11-23");
    expect(insights.days.map((d) => d.date)).toEqual(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"]);
    expect(insights.busiestDay).toBe("2026-11-25"); // 195 min of meetings on Wednesday
    expect(insights.days[2].meetingMinutes).toBe(195);
    expect(insights.byCategory).toMatchObject({ focus: 120, external: 60, interview: 60 });
    expect(insights.backToBackRuns).toBe(1);
    expect(insights.focusGoalMinutes).toBe(600);
  });
});

describe("focus planning", () => {
  it("books the earliest stretch that fits on each day, on the half hour", async () => {
    const { ctx, now } = context("2026-11-26T08:00");
    const { dates, byDay } = await eventsByDay(ctx.provider, local("2026-11-30T00:00"), 2); // next Mon–Tue
    const blocks = planFocusBlocks(byDay, dates, DEFAULT_WORKING_HOURS, now, { targetMinutesPerDay: 120 });
    expect(blocks.map((b) => `${clock(new Date(b.start).toISOString())}–${local(new Date(b.end).toISOString()).toFormat("HH:mm")}`)).toEqual([
      "Mon 11:30–13:30", // 10:00–11:00 is only an hour before the 11:00 1:1
      "Tue 10:00–12:00",
    ]);
  });

  it("leaves days that already have enough focus time alone", async () => {
    const { ctx, now } = context("2026-11-23T08:00");
    const { dates, byDay } = await eventsByDay(ctx.provider, local("2026-11-24T00:00"), 1); // Tuesday: 2 h roadmap focus
    expect(planFocusBlocks(byDay, dates, DEFAULT_WORKING_HOURS, now, { targetMinutesPerDay: 120 })).toEqual([]);
  });

  it("proposes each focus block as its own card", async () => {
    const { ctx, shown } = context("2026-11-26T08:00");
    await tool("propose_focus_blocks").execute({ start_date: "2026-11-30", end_date: "2026-12-01" }, ctx);
    expect(shown.map((p) => [p.action, p.title, clock(p.start)])).toEqual([
      ["create", "Focus time", "Mon 11:30"],
      ["create", "Focus time", "Tue 10:00"],
    ]);
  });
});

describe("bulk moves", () => {
  it("moves several events without stacking them on each other", async () => {
    const { ctx, shown } = context("2026-11-26T08:00");
    const nextWeek = await ctx.provider.listEvents({ start: local("2026-11-30T00:00").toJSDate(), end: local("2026-12-05T00:00").toJSDate() });
    const ids = nextWeek.filter((e) => e.title === "1:1 Priya" || e.title === "1:1 Rahul").map((e) => e.id);

    const result = await tool("propose_move_events").execute(
      { event_ids: ids, start_date: "2026-12-03", end_date: "2026-12-03", earliest: "13:00" },
      ctx,
    );
    expect(result.not_moved).toEqual([]);
    // Priya gets 14:00 (13:00–14:00 is lunch). Rahul is busy until 15:30 and 14:00 is now taken;
    // 15:30 would run straight into the 16:00 product review, so 17:30 (free either side) wins.
    expect(shown.map((p) => [p.title, clock(p.start)])).toEqual([
      ["1:1 Priya", "Thu 14:00"],
      ["1:1 Rahul", "Thu 17:30"],
    ]);
    expect(shown.every((p) => p.action === "update" && p.warnings.length === 0)).toBe(true);
  });
});
