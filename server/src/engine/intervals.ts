/** A half-open time range [start, end) in epoch milliseconds. */
export interface Interval {
  start: number;
  end: number;
}

export const MINUTE = 60_000;

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Sorts intervals and joins any that overlap or touch. Empty intervals are dropped. */
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const current of sorted) {
    const last = merged.at(-1);
    if (last && current.start <= last.end) last.end = Math.max(last.end, current.end);
    else merged.push({ ...current });
  }
  return merged;
}

/** The parts of `from` not covered by `busy`. `busy` must be merged (see mergeIntervals). */
export function subtractIntervals(from: Interval, busy: Interval[]): Interval[] {
  const free: Interval[] = [];
  let cursor = from.start;
  for (const b of busy) {
    if (b.end <= cursor) continue;
    if (b.start >= from.end) break;
    if (b.start > cursor) free.push({ start: cursor, end: b.start });
    cursor = Math.max(cursor, b.end);
  }
  if (cursor < from.end) free.push({ start: cursor, end: from.end });
  return free;
}
