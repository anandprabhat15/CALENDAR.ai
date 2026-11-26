import { DateTime } from "luxon";
import { type Interval, MINUTE, overlaps } from "./intervals.js";
import { atClock } from "./workingHours.js";

export interface RankOptions {
  timeZone: string;
  /** Busy time, used to spot back-to-back slots. */
  busy: Interval[];
  /** Kept free when possible. Default 13:00–14:00. */
  lunch?: { start: string; end: string };
  /** Default 3. */
  maxResults?: number;
}

export interface RankedSlot extends Interval {
  score: number;
  /** Short, user-facing reasons the AI can repeat, e.g. "keeps lunch free". */
  reasons: string[];
}

const PENALTY = { perDayLater: 5, lunch: 30, backToBack: 15 };

/**
 * Scores candidate slots and returns the best few, preferring different days so the options
 * are real alternatives rather than three neighbouring half-hours.
 */
export function rankSlots(candidates: Interval[], options: RankOptions): RankedSlot[] {
  if (candidates.length === 0) return [];
  const lunch = options.lunch ?? { start: "13:00", end: "14:00" };
  const firstDay = DateTime.fromMillis(Math.min(...candidates.map((c) => c.start)), { zone: options.timeZone }).startOf("day");

  const scored = candidates.map((slot): RankedSlot => {
    const local = DateTime.fromMillis(slot.start, { zone: options.timeZone });
    const day = local.startOf("day");
    const reasons: string[] = [];
    let score = 100;

    const daysLater = Math.round(day.diff(firstDay, "days").days);
    score -= daysLater * PENALTY.perDayLater;
    if (daysLater === 0) reasons.push("earliest available day");

    const lunchTime = { start: atClock(day, lunch.start).toMillis(), end: atClock(day, lunch.end).toMillis() };
    if (overlaps(slot, lunchTime)) {
      score -= PENALTY.lunch;
      reasons.push("overlaps lunch");
    } else {
      reasons.push("keeps lunch free");
    }

    const touching = options.busy.filter(
      (b) => Math.abs(b.end - slot.start) < MINUTE || Math.abs(slot.end - b.start) < MINUTE,
    ).length;
    if (touching > 0) {
      score -= touching * PENALTY.backToBack;
      reasons.push("back-to-back with another meeting");
    } else {
      reasons.push("free time before and after");
    }

    return { ...slot, score, reasons };
  });

  scored.sort((a, b) => b.score - a.score || a.start - b.start);

  // First pass: best slot per day. Second pass: fill up if there are fewer days than results.
  const max = options.maxResults ?? 3;
  const dayKey = (s: RankedSlot) => DateTime.fromMillis(s.start, { zone: options.timeZone }).toISODate();
  const picked: RankedSlot[] = [];
  const usedDays = new Set<string | null>();
  for (const slot of scored) {
    if (picked.length === max) break;
    if (usedDays.has(dayKey(slot))) continue;
    usedDays.add(dayKey(slot));
    picked.push(slot);
  }
  for (const slot of scored) {
    if (picked.length === max) break;
    if (!picked.includes(slot)) picked.push(slot);
  }
  return picked.sort((a, b) => b.score - a.score || a.start - b.start);
}
