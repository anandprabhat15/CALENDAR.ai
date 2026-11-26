import type { Attendee, CalendarEvent, Proposal, ProposalEdit } from "@calendar-ai/shared";
import { DateTime } from "luxon";
import { z } from "zod";
import { buildBriefing } from "../briefing.js";
import {
  DEFAULT_WORKING_HOURS,
  type Interval,
  busyFromEvents,
  categorize,
  findFreeSlots,
  findOverlaps,
  myResponse,
  overlaps,
  parseClock,
  planFocusBlocks,
  rankSlots,
} from "../engine/index.js";
import { FOCUS_MINUTES_PER_DAY, buildInsights, eventsByDay } from "../insights.js";
import type { ProposalStore } from "../proposals.js";
import type { CalendarProvider } from "../providers/CalendarProvider.js";

export interface ToolContext {
  provider: CalendarProvider;
  proposals: ProposalStore;
  timeZone: string;
  now: DateTime;
  /** Called when a tool creates a proposal, so the chat can show its card. */
  onProposal: (proposal: Proposal) => void;
}

/** A tool as the agent sees it: a JSON schema for Gemini, and execute() that validates first. */
export interface Tool {
  name: string;
  description: string;
  /** Shown in the chat while the tool runs. */
  status: string;
  parameters: Record<string, unknown>;
  execute(args: unknown, ctx: ToolContext): Promise<Record<string, unknown>>;
}

// One zod schema per tool does two jobs: it becomes the JSON schema Gemini sees, and it validates
// whatever arguments the model sends back before any code runs.
function defineTool<S extends z.ZodType>(spec: {
  name: string;
  description: string;
  status: string;
  schema: S;
  run: (args: z.infer<S>, ctx: ToolContext) => Promise<Record<string, unknown>>;
}): Tool {
  // io: "input" describes what the model may send, so fields with defaults stay optional.
  const { $schema: _, ...parameters } = z.toJSONSchema(spec.schema, { io: "input" });
  return {
    name: spec.name,
    description: spec.description,
    status: spec.status,
    parameters,
    async execute(args, ctx) {
      const parsed = spec.schema.safeParse(args);
      if (!parsed.success) return { error: `Invalid arguments: ${z.prettifyError(parsed.error)}` };
      return spec.run(parsed.data, ctx);
    },
  };
}

const MAX_DAYS = 31;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Date in the user's time zone, YYYY-MM-DD");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Time of day, 24-hour HH:mm");
const duration = z.number().int().min(5).max(480).describe("Length in minutes");
const attendeeList = z.array(z.string()).max(10).default([]).describe("Other people, by name or email. Leave empty for the user alone.");
const dateRange = {
  start_date: date.describe("First day, YYYY-MM-DD, in the user's time zone"),
  end_date: date.describe("Last day (inclusive), YYYY-MM-DD, in the user's time zone"),
};

type DateRangeResult = { ok: true; range: Interval } | { ok: false; error: string };

/** Whole local days start_date..end_date (inclusive) as one interval. */
function dayRange(startDate: string, endDate: string, timeZone: string): DateRangeResult {
  const start = DateTime.fromISO(startDate, { zone: timeZone });
  const end = DateTime.fromISO(endDate, { zone: timeZone }).plus({ days: 1 });
  if (!start.isValid || !end.isValid) return { ok: false, error: "Invalid date." };
  if (end <= start) return { ok: false, error: "end_date must not be before start_date." };
  if (end.diff(start, "days").days > MAX_DAYS) return { ok: false, error: `Ask for at most ${MAX_DAYS} days at a time.` };
  return { ok: true, range: { start: start.toMillis(), end: end.toMillis() } };
}

const toTimeRange = (i: Interval) => ({ start: new Date(i.start), end: new Date(i.end) });
const nameOf = (a: Attendee) => a.name ?? a.email;

/** How a time span is shown to the model: local date, weekday and clock times, plus exact ISO. */
function describeSpan(start: number, end: number, timeZone: string) {
  const s = DateTime.fromMillis(start, { zone: timeZone });
  const e = DateTime.fromMillis(end, { zone: timeZone });
  return { date: s.toISODate(), day: s.toFormat("cccc"), start: s.toFormat("HH:mm"), end: e.toFormat("HH:mm"), start_iso: s.toISO(), end_iso: e.toISO() };
}

function describeEvent(event: CalendarEvent, timeZone: string) {
  return {
    id: event.id,
    title: event.title,
    ...describeSpan(Date.parse(event.start), Date.parse(event.end), timeZone),
    attendees: event.attendees.filter((a) => !a.self).map(nameOf),
    location: event.location,
    agenda: event.description ?? null,
    my_response: myResponse(event) ?? null, // "needsAction" = an invitation not answered yet
  };
}

type PeopleResult = { ok: true; people: Attendee[] } | { ok: false; error: Record<string, unknown> };

/** Names or emails → people. Unknown or ambiguous names become an error for the model to ask about. */
async function resolvePeople(queries: string[], provider: CalendarProvider): Promise<PeopleResult> {
  const people: Attendee[] = [];
  for (const query of queries) {
    const matches = await provider.findPeople(query);
    if (matches.length === 0) return { ok: false, error: { error: `No one matches "${query}". Ask the user for their email address.` } };
    if (matches.length > 1) {
      return { ok: false, error: { error: `"${query}" is ambiguous`, candidates: matches.map((m) => `${m.name} <${m.email}>`) } };
    }
    people.push(matches[0]);
  }
  return { ok: true, people };
}

/**
 * Everything the user should know before confirming a change to [start, end):
 * clashes with their own events, busy or unknown attendees, and times outside working hours.
 */
async function warningsFor(
  ctx: ToolContext,
  slot: Interval,
  people: Attendee[],
  ignore?: CalendarEvent, // the event being moved, which shouldn't clash with itself
): Promise<string[]> {
  const { provider, timeZone } = ctx;
  const warnings: string[] = [];
  const range = toTimeRange(slot);

  const own = await provider.listEvents(range);
  for (const e of own.filter((e) => e.id !== ignore?.id)) {
    if (e.attendees.find((a) => a.self)?.responseStatus === "declined") continue;
    const span = describeSpan(Date.parse(e.start), Date.parse(e.end), timeZone);
    warnings.push(`Overlaps "${e.title}" (${span.start}–${span.end})`);
  }

  const ignored = ignore && { start: Date.parse(ignore.start), end: Date.parse(ignore.end) };
  const busy = await provider.getBusy(people.map((p) => p.email), range);
  for (const person of people) {
    const intervals = busy.get(person.email);
    if (!intervals) warnings.push(`${nameOf(person)}'s availability is unknown`);
    else if (intervals.some((i) => overlaps(i, slot) && !(ignored && i.start === ignored.start && i.end === ignored.end))) {
      warnings.push(`${nameOf(person)} is busy then`);
    }
  }

  const start = DateTime.fromMillis(slot.start, { zone: timeZone });
  const end = DateTime.fromMillis(slot.end, { zone: timeZone });
  const minutes = (t: DateTime) => t.hour * 60 + t.minute;
  const hours = DEFAULT_WORKING_HOURS;
  if (
    !hours.days.includes(start.weekday) ||
    minutes(start) < parseClock(hours.start) ||
    minutes(end) > parseClock(hours.end) ||
    !start.hasSame(end, "day")
  ) {
    warnings.push(`Outside working hours (${hours.start}–${hours.end}, Mon–Fri)`);
  }
  return warnings;
}

/** What the model hears back after proposing: nothing has happened yet. */
function proposed(proposal: Proposal) {
  return {
    proposal_id: proposal.id,
    status: "awaiting_user_confirmation",
    warnings: proposal.warnings,
    note: "Nothing has changed yet. A card with Confirm and Cancel is shown to the user.",
  };
}

// ---------- Planning: shared by the propose_* tools and by the user editing a card ----------

interface TimeSpec {
  title: string;
  start: DateTime;
  minutes: number;
}

/** The context for revising a card: the user's time zone, and the store's clock for "now". */
function editContext(ctx: ToolContext, edit: ProposalEdit): ToolContext {
  return { ...ctx, timeZone: edit.timeZone, now: DateTime.fromMillis(ctx.proposals.now(), { zone: edit.timeZone }) };
}

/** Applies a card edit to a title/start/length; omitted fields keep their values. */
function applyEdit<T extends TimeSpec>(spec: T, edit: ProposalEdit): T {
  const local = spec.start.setZone(edit.timeZone);
  const start = DateTime.fromISO(`${edit.date ?? local.toISODate()}T${edit.start ?? local.toFormat("HH:mm")}`, { zone: edit.timeZone });
  return { ...spec, title: edit.title?.trim() || spec.title, start, minutes: edit.durationMinutes ?? spec.minutes };
}

interface CreateSpec extends TimeSpec {
  people: Attendee[];
  description?: string;
  location?: string;
}

async function planCreate(ctx: ToolContext, spec: CreateSpec): Promise<Proposal | { error: string }> {
  const { provider, proposals, now } = ctx;
  if (!spec.start.isValid) return { error: "Invalid date or time." };
  if (spec.start < now) return { error: "That time is in the past." };
  const end = spec.start.plus({ minutes: spec.minutes });

  const event = {
    title: spec.title,
    start: spec.start.toISO()!,
    end: end.toISO()!,
    attendees: spec.people,
    description: spec.description,
    location: spec.location,
  };
  const slot = { start: spec.start.toMillis(), end: end.toMillis() };
  return proposals.create(
    { ...event, action: "create", attendees: spec.people.map(nameOf), warnings: await warningsFor(ctx, slot, spec.people) },
    async () => {
      await provider.createEvent(event);
    },
    (edit) => planCreate(editContext(ctx, edit), applyEdit(spec, edit)),
  );
}

async function planUpdate(ctx: ToolContext, event: CalendarEvent, spec: TimeSpec): Promise<Proposal | { error: string }> {
  const { provider, proposals, now } = ctx;
  if (!spec.start.isValid) return { error: "Invalid date or time." };
  if (spec.start < now) return { error: "That time is in the past." };
  const end = spec.start.plus({ minutes: spec.minutes });

  const others = event.attendees.filter((a) => !a.self);
  const changes = { title: spec.title, start: spec.start.toISO()!, end: end.toISO()! };
  return proposals.create(
    {
      action: "update",
      ...changes,
      previous: { start: event.start, end: event.end },
      attendees: others.map(nameOf),
      location: event.location,
      description: event.description,
      warnings: await warningsFor(ctx, { start: spec.start.toMillis(), end: end.toMillis() }, others, event),
    },
    async () => {
      await provider.updateEvent(event.id, changes);
    },
    async (edit) => {
      const current = await provider.getEvent(event.id); // it may have changed since the card was made
      if (!current) return { error: "That event no longer exists." };
      return planUpdate(editContext(ctx, edit), current, applyEdit(spec, edit));
    },
  );
}

// ---------- Read tools ----------

const listEvents = defineTool({
  name: "list_events",
  description: "List the user's events between two dates (inclusive), with their ids. Use for any question about what's on the calendar.",
  status: "Reading your calendar…",
  schema: z.object(dateRange),
  async run(args, { provider, timeZone }) {
    const range = dayRange(args.start_date, args.end_date, timeZone);
    if (!range.ok) return { error: range.error };
    const events = await provider.listEvents(toTimeRange(range.range));
    return { events: events.map((e) => describeEvent(e, timeZone)) };
  },
});

const findFreeSlotsTool = defineTool({
  name: "find_free_slots",
  description:
    "Find the best times when the user and the given attendees are all free, within working hours. " +
    "Returns up to 3 ranked options with reasons. Always use this to answer availability questions; never work out free time yourself.",
  status: "Checking availability…",
  schema: z.object({
    ...dateRange,
    duration_minutes: duration,
    attendees: attendeeList,
    earliest: clock.optional().describe("Daily lower bound, e.g. '11:00' for 'not before 11'"),
    latest: clock.optional().describe("Daily upper bound for the meeting to end, e.g. '16:00'"),
    buffer_minutes: z.number().int().min(0).max(60).default(0).describe("Free time to keep before and after"),
  }),
  async run(args, { provider, timeZone, now }) {
    const days = dayRange(args.start_date, args.end_date, timeZone);
    if (!days.ok) return { error: days.error };
    const range = { start: Math.max(days.range.start, now.toMillis()), end: days.range.end };
    if (range.end <= range.start) return { error: "That range is already in the past." };

    const resolved = await resolvePeople(args.attendees, provider);
    if (!resolved.ok) return resolved.error;
    const people = resolved.people;

    const ownBusy = busyFromEvents(await provider.listEvents(toTimeRange(range)), provider.self.email);
    const othersBusy = await provider.getBusy(people.map((p) => p.email), toTimeRange(range));
    const unknown = people.filter((p) => !othersBusy.has(p.email));

    const candidates = findFreeSlots({
      range,
      durationMinutes: args.duration_minutes,
      busy: [...ownBusy, ...[...othersBusy.values()].flat()],
      timeZone,
      workingHours: DEFAULT_WORKING_HOURS,
      bufferMinutes: args.buffer_minutes,
      earliest: args.earliest,
      latest: args.latest,
    });
    const ranked = rankSlots(candidates, { timeZone, busy: ownBusy });

    return {
      attendees: people.map(nameOf),
      availability_unknown: unknown.map(nameOf),
      working_hours: `${DEFAULT_WORKING_HOURS.start}–${DEFAULT_WORKING_HOURS.end}, Mon–Fri`,
      total_free_slots: candidates.length,
      options: ranked.map((slot) => ({ ...describeSpan(slot.start, slot.end, timeZone), reasons: slot.reasons })),
    };
  },
});

const checkConflicts = defineTool({
  name: "check_conflicts",
  description: "Find events that overlap each other (double bookings) between two dates (inclusive).",
  status: "Looking for conflicts…",
  schema: z.object(dateRange),
  async run(args, { provider, timeZone }) {
    const range = dayRange(args.start_date, args.end_date, timeZone);
    if (!range.ok) return { error: range.error };
    const overlapping = findOverlaps(await provider.listEvents(toTimeRange(range.range)));
    return {
      conflicts: overlapping.map((o) => ({
        events: [
          { id: o.a.id, title: o.a.title },
          { id: o.b.id, title: o.b.title },
        ],
        overlap: describeSpan(o.start, o.end, timeZone),
      })),
    };
  },
});

// ---------- Proposal tools: they never change the calendar ----------

const proposeCreate = defineTool({
  name: "propose_create_event",
  description:
    "Prepare a new event for the user to confirm. Does NOT create it: the user sees a card with Confirm and Cancel. " +
    "Use the exact date and start of an option from find_free_slots when the user picks one.",
  status: "Preparing the event…",
  schema: z.object({
    title: z.string().min(1).max(120).describe("Short event title, e.g. 'Roadmap sync'"),
    date,
    start: clock.describe("Start time, 24-hour HH:mm, in the user's time zone"),
    duration_minutes: duration,
    attendees: attendeeList,
    description: z.string().max(2000).optional().describe("Agenda or notes"),
    location: z.string().max(200).optional(),
  }),
  async run(args, ctx) {
    const resolved = await resolvePeople(args.attendees, ctx.provider);
    if (!resolved.ok) return resolved.error;
    const result = await planCreate(ctx, {
      title: args.title,
      start: DateTime.fromISO(`${args.date}T${args.start}`, { zone: ctx.timeZone }),
      minutes: args.duration_minutes,
      people: resolved.people,
      description: args.description,
      location: args.location,
    });
    if ("error" in result) return result;
    ctx.onProposal(result);
    return proposed(result);
  },
});

const proposeUpdate = defineTool({
  name: "propose_update_event",
  description:
    "Prepare a change to an existing event (move it, change its length or rename it) for the user to confirm. " +
    "Does NOT change it. Get the event_id from list_events or check_conflicts first. Omitted fields stay the same.",
  status: "Preparing the change…",
  schema: z.object({
    event_id: z.string().min(1),
    date: date.optional().describe("New date, YYYY-MM-DD"),
    start: clock.optional().describe("New start time, HH:mm"),
    duration_minutes: duration.optional().describe("New length in minutes"),
    title: z.string().min(1).max(120).optional().describe("New title"),
  }),
  async run(args, ctx) {
    const event = await ctx.provider.getEvent(args.event_id);
    if (!event) return { error: "No event with that id. Call list_events to get current ids." };
    if (args.date === undefined && args.start === undefined && args.duration_minutes === undefined && args.title === undefined) {
      return { error: "Nothing to change." };
    }

    const current = { title: event.title, start: DateTime.fromISO(event.start, { zone: ctx.timeZone }) };
    const minutes = DateTime.fromISO(event.end).diff(current.start, "minutes").minutes;
    const spec = applyEdit(
      { ...current, minutes },
      { title: args.title, date: args.date, start: args.start, durationMinutes: args.duration_minutes, timeZone: ctx.timeZone },
    );
    const result = await planUpdate(ctx, event, spec);
    if ("error" in result) return result;
    ctx.onProposal(result);
    return proposed(result);
  },
});

const proposeDelete = defineTool({
  name: "propose_delete_event",
  description: "Prepare the removal of an event for the user to confirm. Does NOT delete it. Get the event_id from list_events first.",
  status: "Preparing the removal…",
  schema: z.object({ event_id: z.string().min(1) }),
  async run(args, ctx) {
    const event = await ctx.provider.getEvent(args.event_id);
    if (!event) return { error: "No event with that id. Call list_events to get current ids." };
    const others = event.attendees.filter((a) => !a.self);
    const proposal = ctx.proposals.create(
      {
        action: "delete",
        title: event.title,
        start: event.start,
        end: event.end,
        attendees: others.map(nameOf),
        location: event.location,
        description: event.description,
        warnings: others.length > 0 ? [`Also removes it for ${others.length === 1 ? "1 other attendee" : `${others.length} other attendees`}`] : [],
      },
      async () => {
        await ctx.provider.deleteEvent(event.id);
      },
    );
    ctx.onProposal(proposal);
    return proposed(proposal);
  },
});

// ---------- Briefing, conflict fixes and invitations ----------

const dayBriefing = defineTool({
  name: "get_day_briefing",
  description:
    "Summary of the user's day (today, or the next working day after hours): meeting load, free time, back-to-back runs, " +
    "meetings without an agenda, plus double bookings and unanswered invitations in the next 7 days.",
  status: "Preparing your briefing…",
  schema: z.object({}),
  async run(_args, { provider, now }) {
    return { briefing: await buildBriefing(provider, now) };
  },
});

/**
 * How costly an event is to move: an unanswered invitation is easiest (just decline it), then
 * meetings with fewer people; customer meetings are the last thing to move.
 */
function moveCost(event: CalendarEvent): number {
  if (myResponse(event) === "needsAction") return -100;
  const others = event.attendees.filter((a) => !a.self).length;
  return others * 10 + (categorize(event) === "external" ? 50 : 0);
}

/** The best new times for one event, keeping its length and checking everyone in it. */
async function alternativesFor(ctx: ToolContext, event: CalendarEvent) {
  const { provider, timeZone, now } = ctx;
  const original = { start: Date.parse(event.start), end: Date.parse(event.end) };
  const dayStart = DateTime.fromMillis(original.start, { zone: timeZone }).startOf("day");
  const range = { start: Math.max(dayStart.toMillis(), now.toMillis()), end: dayStart.plus({ days: 4 }).toMillis() };
  const people = event.attendees.filter((a) => !a.self);

  const own = busyFromEvents(
    (await provider.listEvents(toTimeRange(range))).filter((e) => e.id !== event.id),
    provider.self.email,
  );
  const theirs = [...(await provider.getBusy(people.map((p) => p.email), toTimeRange(range))).values()]
    .flat()
    .filter((i) => !(i.start === original.start && i.end === original.end)); // the event itself
  const candidates = findFreeSlots({
    range,
    durationMinutes: (original.end - original.start) / 60_000,
    busy: [...own, ...theirs],
    timeZone,
    workingHours: DEFAULT_WORKING_HOURS,
  });
  return rankSlots(candidates, { timeZone, busy: own }).map((s) => ({ ...describeSpan(s.start, s.end, timeZone), reasons: s.reasons }));
}

const suggestConflictFixes = defineTool({
  name: "suggest_conflict_fixes",
  description:
    "For each upcoming double booking between two dates (inclusive), decide which event should give way and how: " +
    "decline an unanswered invitation, or move an event (with ranked new times that suit everyone in it). " +
    "Call this before proposing fixes for conflicts; then use propose_rsvp or propose_update_event.",
  status: "Working out how to fix the clashes…",
  schema: z.object(dateRange),
  async run(args, ctx) {
    const range = dayRange(args.start_date, args.end_date, ctx.timeZone);
    if (!range.ok) return { error: range.error };
    const events = (await ctx.provider.listEvents(toTimeRange(range.range))).filter((e) => myResponse(e) !== "declined");
    const upcoming = findOverlaps(events).filter((o) => o.end > ctx.now.toMillis());

    const fixes = [];
    for (const { a, b } of upcoming) {
      const [keep, give] = moveCost(a) <= moveCost(b) ? [b, a] : [a, b];
      const conflict = [a.title, b.title];
      const event = { id: give.id, ...describeSpan(Date.parse(give.start), Date.parse(give.end), ctx.timeZone), title: give.title };
      if (myResponse(give) === "needsAction") {
        fixes.push({ conflict, suggestion: "decline_invitation", event, keep: keep.title, reason: "You haven't accepted this invitation yet, so declining it frees the time without moving anyone." });
        continue;
      }
      const reason =
        categorize(keep) === "external"
          ? `"${keep.title}" is with people outside your company, so it's the one to keep.`
          : `"${give.title}" has fewer people to reschedule than "${keep.title}".`;
      fixes.push({ conflict, suggestion: "move", event, keep: keep.title, reason, options: await alternativesFor(ctx, give) });
    }
    return { fixes, note: fixes.length === 0 ? "No upcoming conflicts in that range." : undefined };
  },
});

const proposeRsvp = defineTool({
  name: "propose_rsvp",
  description: "Prepare a reply to an invitation (accept, decline or tentative) for the user to confirm. Does NOT send it.",
  status: "Preparing your reply…",
  schema: z.object({
    event_id: z.string().min(1),
    response: z.enum(["accepted", "declined", "tentative"]),
  }),
  async run(args, ctx) {
    const event = await ctx.provider.getEvent(args.event_id);
    if (!event) return { error: "No event with that id. Call list_events to get current ids." };
    if (!event.attendees.some((a) => a.self)) return { error: "The user isn't a guest of this event, so there's nothing to reply to." };

    const warnings: string[] = [];
    if (args.response !== "declined") {
      const slot = { start: Date.parse(event.start), end: Date.parse(event.end) };
      for (const other of await ctx.provider.listEvents(toTimeRange(slot))) {
        if (other.id === event.id || myResponse(other) === "declined") continue;
        const span = describeSpan(Date.parse(other.start), Date.parse(other.end), ctx.timeZone);
        warnings.push(`Overlaps "${other.title}" (${span.start}–${span.end})`);
      }
    }
    const proposal = ctx.proposals.create(
      {
        action: "rsvp",
        response: args.response,
        title: event.title,
        start: event.start,
        end: event.end,
        attendees: event.attendees.filter((a) => !a.self).map(nameOf),
        location: event.location,
        description: event.description,
        warnings,
      },
      async () => {
        await ctx.provider.respond(event.id, args.response);
      },
    );
    ctx.onProposal(proposal);
    return proposed(proposal);
  },
});

// ---------- Insights, focus time and bulk moves ----------

const getInsights = defineTool({
  name: "get_insights",
  description:
    "Where the user's time goes in the Monday–Sunday week containing a date: meeting vs focus vs free time per day, " +
    "minutes by meeting type, back-to-back runs, deep-work blocks and the busiest day.",
  status: "Crunching your week…",
  schema: z.object({ week_of: date.describe("Any date in the week, YYYY-MM-DD") }),
  async run(args, { provider, timeZone }) {
    const day = DateTime.fromISO(args.week_of, { zone: timeZone });
    if (!day.isValid) return { error: "Invalid date." };
    return { insights: await buildInsights(provider, day) };
  },
});

const proposeFocusBlocks = defineTool({
  name: "propose_focus_blocks",
  description:
    "Prepare focus-time blocks so each working day between two dates (inclusive) reaches a daily focus target, " +
    "in the earliest free time. Each block is a separate card the user confirms. Does NOT book anything.",
  status: "Finding room for focus time…",
  schema: z.object({
    ...dateRange,
    minutes_per_day: z.number().int().min(30).max(240).default(FOCUS_MINUTES_PER_DAY).describe("Daily focus target in minutes"),
  }),
  async run(args, ctx) {
    const range = dayRange(args.start_date, args.end_date, ctx.timeZone);
    if (!range.ok) return { error: range.error };
    const start = DateTime.fromMillis(range.range.start, { zone: ctx.timeZone });
    const days = Math.round((range.range.end - range.range.start) / 86_400_000);
    const { dates, byDay } = await eventsByDay(ctx.provider, start, days);
    const blocks = planFocusBlocks(byDay, dates, DEFAULT_WORKING_HOURS, ctx.now, {
      targetMinutesPerDay: args.minutes_per_day,
      minMinutes: Math.min(60, args.minutes_per_day),
    });

    const cards = [];
    for (const block of blocks) {
      const result = await planCreate(ctx, {
        title: "Focus time",
        start: DateTime.fromMillis(block.start, { zone: ctx.timeZone }),
        minutes: (block.end - block.start) / 60_000,
        people: [],
        description: "Protected focus time, booked with CALENDAR.ai.",
      });
      if ("error" in result) continue;
      ctx.onProposal(result);
      cards.push(describeSpan(block.start, block.end, ctx.timeZone));
    }
    return {
      proposed_blocks: cards,
      note: cards.length === 0 ? "Every day already meets the target, or there's no free time long enough." : "Each block is a separate card; nothing is booked yet.",
    };
  },
});

const proposeMoveEvents = defineTool({
  name: "propose_move_events",
  description:
    "Move several events at once (e.g. 'all my Friday 1:1s to Monday afternoon'). Finds a new time for each event in the " +
    "range that suits everyone in it, without putting two moved events on top of each other, and prepares one card per " +
    "move. Get the ids from list_events first. Does NOT change anything.",
  status: "Planning the moves…",
  schema: z.object({
    event_ids: z.array(z.string().min(1)).min(1).max(10),
    ...dateRange,
    earliest: clock.optional().describe("Daily lower bound, e.g. '13:00' for 'afternoon'"),
    latest: clock.optional().describe("Daily upper bound for the meeting to end"),
  }),
  async run(args, ctx) {
    const { provider, timeZone, now } = ctx;
    const days = dayRange(args.start_date, args.end_date, timeZone);
    if (!days.ok) return { error: days.error };
    const range = { start: Math.max(days.range.start, now.toMillis()), end: days.range.end };
    if (range.end <= range.start) return { error: "That range is already in the past." };

    const calendar = await provider.listEvents(toTimeRange(range));
    const reserved: Interval[] = []; // new slots already given to earlier events in this batch
    const moved = [];
    const notMoved = [];
    for (const id of args.event_ids) {
      const event = await provider.getEvent(id);
      if (!event) {
        notMoved.push({ id, reason: "No event with that id." });
        continue;
      }
      const original = { start: Date.parse(event.start), end: Date.parse(event.end) };
      const people = event.attendees.filter((a) => !a.self);
      const own = busyFromEvents(calendar.filter((e) => e.id !== event.id), provider.self.email);
      const theirs = [...(await provider.getBusy(people.map((p) => p.email), toTimeRange(range))).values()]
        .flat()
        .filter((i) => !(i.start === original.start && i.end === original.end));
      const minutes = (original.end - original.start) / 60_000;
      const candidates = findFreeSlots({
        range,
        durationMinutes: minutes,
        busy: [...own, ...theirs, ...reserved],
        timeZone,
        workingHours: DEFAULT_WORKING_HOURS,
        earliest: args.earliest,
        latest: args.latest,
      });
      const best = rankSlots(candidates, { timeZone, busy: [...own, ...reserved] })[0];
      if (!best) {
        notMoved.push({ id, title: event.title, reason: "No time in that range suits everyone in it." });
        continue;
      }
      reserved.push(best);
      const result = await planUpdate(ctx, event, { title: event.title, start: DateTime.fromMillis(best.start, { zone: timeZone }), minutes });
      if ("error" in result) {
        notMoved.push({ id, title: event.title, reason: result.error });
        continue;
      }
      ctx.onProposal(result);
      moved.push({ title: event.title, to: describeSpan(best.start, best.end, timeZone) });
    }
    return { proposed_moves: moved, not_moved: notMoved, note: "One card per move; nothing has changed yet." };
  },
});

export const tools: Tool[] = [
  listEvents,
  findFreeSlotsTool,
  checkConflicts,
  dayBriefing,
  suggestConflictFixes,
  getInsights,
  proposeCreate,
  proposeUpdate,
  proposeMoveEvents,
  proposeDelete,
  proposeRsvp,
  proposeFocusBlocks,
];
