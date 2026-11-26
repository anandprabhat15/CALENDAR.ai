// Display and form helpers. All times are shown and edited in the browser's time zone.

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

export const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "Mon 30 Nov, 10:00–10:30" */
export function formatSpan(start: string, end: string): string {
  const s = new Date(start);
  const e = new Date(end);
  return `${dayFormat.format(s)}, ${timeFormat.format(s)}–${timeFormat.format(e)}`;
}

/** "Tue 1 Dec" */
export function formatDay(iso: string): string {
  return dayFormat.format(new Date(iso));
}

/** "14:30" */
export function formatTime(iso: string): string {
  return timeFormat.format(new Date(iso));
}

/** 195 → "3h 15m" */
export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = Math.round(total % 60);
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Value for <input type="date">: YYYY-MM-DD in local time. */
export function dateInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Value for <input type="time">: HH:mm in local time. */
export function timeInput(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Local date + time inputs → Date. */
export function fromInputs(date: string, time: string): Date {
  return new Date(`${date}T${time}:00`);
}

/** ISO 8601 with the local UTC offset, e.g. 2026-11-30T10:00:00+05:30 (what the API expects). */
export function toLocalIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `${dateInput(date)}T${timeInput(date)}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
