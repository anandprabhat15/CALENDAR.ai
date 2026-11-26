import { DateTime } from "luxon";
import { type Interval, MINUTE, mergeIntervals, subtractIntervals } from "./intervals.js";
import { type WorkingHours, parseClock, workingWindows } from "./workingHours.js";

export interface SlotRequest {
  /** Where to search, e.g. now → end of next week. */
  range: Interval;
  durationMinutes: number;
  /** Busy time of everyone involved; overlapping entries are fine. */
  busy: Interval[];
  timeZone: string;
  workingHours: WorkingHours;
  /** Free time to keep before and after the slot. Default 0. */
  bufferMinutes?: number;
  /** Slot starts are aligned to this grid in local time (30 → :00 and :30). Default 30. */
  stepMinutes?: number;
  /** Daily bounds that tighten working hours, e.g. "not before 11" → earliest "11:00". */
  earliest?: string;
  latest?: string;
}

/** Every slot of the requested length that fits in free working time, in time order. */
export function findFreeSlots(req: SlotRequest): Interval[] {
  const step = req.stepMinutes ?? 30;
  const duration = req.durationMinutes * MINUTE;
  const buffer = (req.bufferMinutes ?? 0) * MINUTE;

  const hours: WorkingHours = {
    days: req.workingHours.days,
    start: later(req.workingHours.start, req.earliest),
    end: earlier(req.workingHours.end, req.latest),
  };
  const busy = mergeIntervals(req.busy.map((b) => ({ start: b.start - buffer, end: b.end + buffer })));

  const slots: Interval[] = [];
  for (const window of workingWindows(req.range, hours, req.timeZone)) {
    for (const gap of subtractIntervals(window, busy)) {
      for (let start = alignUp(gap.start, step, req.timeZone); start + duration <= gap.end; start += step * MINUTE) {
        slots.push({ start, end: start + duration });
      }
    }
  }
  return slots;
}

/** Rounds up to the next multiple of `step` minutes on the local clock. */
function alignUp(ms: number, step: number, timeZone: string): number {
  const local = DateTime.fromMillis(ms, { zone: timeZone });
  const minuteOfDay = local.hour * 60 + local.minute + (local.second > 0 || local.millisecond > 0 ? 1 : 0);
  const aligned = Math.ceil(minuteOfDay / step) * step;
  return local.startOf("minute").plus({ minutes: aligned - local.hour * 60 - local.minute }).toMillis();
}

function later(a: string, b?: string): string {
  return b !== undefined && parseClock(b) > parseClock(a) ? b : a;
}

function earlier(a: string, b?: string): string {
  return b !== undefined && parseClock(b) < parseClock(a) ? b : a;
}
