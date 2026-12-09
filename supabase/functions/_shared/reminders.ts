// Reminder timing for push notifications: which schedules are due, and when.
//
// This module is plain TypeScript with no Deno or browser APIs, so the Edge Functions
// (Deno) and the test suite (Node) run exactly the same code.
//
// The organizer stores each schedule as a wall-clock time on a calendar date, such as
// "21:00 on 2026-12-03, every day". A server has no "local time", so each account has an
// IANA time zone (for example "America/Toronto"). Each occurrence is converted to one
// exact instant in that zone, which is how daylight saving time is handled explicitly.

export type Frequency = "once" | "daily" | "weekdays" | "weekly" | "monthly";

export interface ReminderSchedule {
  id: string;
  date: string; // first date, YYYY-MM-DD
  time: string; // HH:MM, 24-hour wall clock
  frequency: Frequency;
  weekdays: number[]; // 0 = Sunday, used by "weekdays"
  paused: boolean;
  note: string;
  target: { kind: string; id: string };
  timeZone?: string;
}

export interface Occurrence {
  scheduleId: string;
  at: number; // epoch milliseconds
  localDay: string; // the calendar date the occurrence belongs to, in the account's zone
}

const DAY_MS = 86_400_000;
const dayPattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
const frequencies: readonly Frequency[] = ["once", "daily", "weekdays", "weekly", "monthly"];

// ---------------------------------------------------------------------------------------
// Calendar dates, with no time zone involved. A date's weekday is the same everywhere.

function dayParts(day: string) {
  const match = dayPattern.exec(day);
  return match ? { year: +match[1], month: +match[2], date: +match[3] } : null;
}

export function validDay(day: unknown): day is string {
  if (typeof day !== "string") return false;
  const parts = dayParts(day);
  if (!parts) return false;
  const value = new Date(Date.UTC(parts.year, parts.month - 1, parts.date));
  return value.getUTCFullYear() === parts.year && value.getUTCMonth() === parts.month - 1 &&
    value.getUTCDate() === parts.date;
}

export function validTime(time: unknown): time is string {
  return typeof time === "string" && timePattern.test(time);
}

function utcDay(day: string) {
  const { year, month, date } = dayParts(day)!;
  return new Date(Date.UTC(year, month - 1, date));
}

export function addDays(day: string, amount: number) {
  return new Date(utcDay(day).getTime() + amount * DAY_MS).toISOString().slice(0, 10);
}

/** Same rules as occursOn in src/utils/schedules.ts (a test checks they agree). */
export function occursOnDay(schedule: ReminderSchedule, day: string) {
  if (schedule.paused || !validDay(day) || day < schedule.date) return false;
  const date = utcDay(day), start = utcDay(schedule.date);
  switch (schedule.frequency) {
    case "once": return day === schedule.date;
    case "daily": return true;
    case "weekdays": return schedule.weekdays.includes(date.getUTCDay());
    case "weekly": return date.getUTCDay() === start.getUTCDay();
    case "monthly": return date.getUTCDate() === start.getUTCDate(); // months without that date are skipped
  }
}

// ---------------------------------------------------------------------------------------
// Time zones. Intl (built into Deno, Node and browsers) knows every IANA zone's history of
// UTC offsets, so no time zone library is needed.

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timeZone, format);
  }
  return format;
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || !timeZone || timeZone.length > 64) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall clock in a zone at an instant. */
export function wallClock(at: number, timeZone: string) {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(at))) parts[part.type] = part.value;
  const hour = parts.hour === "24" ? "00" : parts.hour; // some engines print midnight as 24
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    day,
    time: `${hour}:${parts.minute}`,
    // The wall clock read as if it were UTC; minus the instant, this is the zone's offset.
    asUtc: Date.UTC(+parts.year, +parts.month - 1, +parts.day, +hour, +parts.minute, +parts.second),
  };
}

function offsetAt(at: number, timeZone: string) {
  const whole = Math.floor(at / 1000) * 1000;
  return wallClock(whole, timeZone).asUtc - whole;
}

/**
 * The instant at which a zone's clocks show `time` on `day`.
 *
 * Daylight saving time makes this tricky twice a year:
 *  - Spring forward: some wall times never happen (02:30 is skipped in Toronto). The
 *    reminder moves forward by the size of the jump (02:30 becomes 03:30), so it is late
 *    rather than lost.
 *  - Fall back: some wall times happen twice (01:30 occurs in EDT, then again in EST).
 *    The earlier one is used, so the reminder is sent once, not twice.
 */
export function localTimeToInstant(day: string, time: string, timeZone: string) {
  const { year, month, date } = dayParts(day)!;
  const [hour, minute] = time.split(":").map(Number);
  const guess = Date.UTC(year, month - 1, date, hour, minute);
  // A zone changes offset at most once in any two-day span, so the offsets a day either
  // side cover both possibilities.
  const before = guess - offsetAt(guess - DAY_MS, timeZone);
  const after = guess - offsetAt(guess + DAY_MS, timeZone);
  const matches = [...new Set([before, after])]
    .filter(at => {
      const wall = wallClock(at, timeZone);
      return wall.day === day && wall.time === time;
    })
    .sort((a, b) => a - b);
  if (matches.length) return matches[0];
  return before; // the skipped hour: the pre-jump offset lands just after the jump
}

/** Occurrences with from < at <= to. Windows are short (minutes to hours). */
export function occurrencesBetween(schedule: ReminderSchedule, timeZone: string, from: number, to: number): Occurrence[] {
  if (!(to > from) || to - from > 3 * DAY_MS) throw new Error("Occurrence windows must be positive and at most three days.");
  const found: Occurrence[] = [];
  const last = addDays(wallClock(to, timeZone).day, 1);
  let day = addDays(wallClock(from, timeZone).day, -1);
  if (day < schedule.date) day = schedule.date;
  for (; day <= last; day = addDays(day, 1)) {
    if (!occursOnDay(schedule, day)) continue;
    const at = localTimeToInstant(day, schedule.time, timeZone);
    if (at > from && at <= to) found.push({ scheduleId: schedule.id, at, localDay: day });
  }
  return found;
}

// ---------------------------------------------------------------------------------------
// Quiet hours: a nightly window (which may cross midnight) when reminders are skipped.

export function normalizeClock(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const short = value.slice(0, 5); // PostgreSQL returns time values as HH:MM:SS
  return validTime(short) ? short : null;
}

export function inQuietHours(at: number, timeZone: string, start: unknown, end: unknown) {
  const from = normalizeClock(start), until = normalizeClock(end);
  if (!from || !until || from === until) return false;
  const now = wallClock(at, timeZone).time;
  return from < until ? now >= from && now < until : now >= from || now < until;
}

// ---------------------------------------------------------------------------------------
// Reading schedules out of a stored organizer document.
//
// The organizer is written by the user's own browser, so the server treats it as
// untrusted input: anything malformed is skipped, never trusted. This code only reads;
// it never changes or re-saves the organizer, so du'a IDs it does not recognize (from
// newer app versions) are left exactly as they are.

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const shortText = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

export function readSchedules(organizer: unknown): ReminderSchedule[] {
  if (!record(organizer) || !Array.isArray(organizer.schedules)) return [];
  const extension = record(organizer.routineState) ? organizer.routineState : {};
  const routines = new Map<string, { timeZone: string; paused: boolean }>();
  if (Array.isArray(extension.routines)) for (const routine of extension.routines) {
    if (record(routine) && typeof routine.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(routine.id) &&
      isValidTimeZone(routine.timeZone) && typeof routine.paused === 'boolean') routines.set(routine.id, { timeZone: routine.timeZone, paused: routine.paused });
  }
  const seen = new Set<string>();
  const schedules: ReminderSchedule[] = [];
  const entries = [
    ...organizer.schedules.map(item => ({ item, routineSchedule: false })),
    ...(Array.isArray(extension.schedules) ? extension.schedules.map(item => ({ item, routineSchedule: true })) : []),
  ];
  for (const { item, routineSchedule } of entries) {
    if (!record(item) || !shortText(item.id, 128) || seen.has(item.id as string)) continue;
    const recurrence = item.recurrence, target = item.target;
    if (!validDay(item.date) || !validTime(item.time) || !record(recurrence) || !record(target)) continue;
    if (!frequencies.includes(recurrence.frequency as Frequency)) continue;
    const weekdays = Array.isArray(recurrence.weekdays) ? recurrence.weekdays : [];
    if (!weekdays.every(n => Number.isInteger(n) && n >= 0 && n <= 6)) continue;
    if (typeof item.paused !== "boolean" || !shortText(target.kind, 32) || !shortText(target.id, 256)) continue;
    const routine = target.kind === 'routine' ? routines.get(target.id as string) : undefined;
    if (routineSchedule ? !routine : target.kind === 'routine') continue;
    seen.add(item.id as string);
    schedules.push({
      id: item.id as string, date: item.date, time: item.time,
      frequency: recurrence.frequency as Frequency, weekdays: weekdays as number[],
      paused: item.paused || !!routine?.paused, note: typeof item.note === "string" ? item.note : "",
      target: { kind: target.kind as string, id: target.id as string },
      ...(routine ? { timeZone: routine.timeZone } : {}),
    });
  }
  return schedules;
}

// ---------------------------------------------------------------------------------------
// What the notification says. Lock screens are visible to anyone nearby, so by default the
// text is generic. Details appear only if the account turned previews on.

export const genericReminder = { title: "Ijabah", body: "A moment set aside for your du’a." };
export const testReminder = {
  title: "Ijabah",
  body: "This is a test reminder. If you can read it, reminders can reach this device.",
};

function clean(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  // Remove control characters (including line breaks), then collapse spaces.
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

/** Only details stored in the organizer can be shown; the public catalog text is not on the server. */
export function reminderMessage(schedule: ReminderSchedule, organizer: unknown, showPreviews: boolean) {
  if (!showPreviews || schedule.target.kind === 'routine') return genericReminder;
  const data = record(organizer) ? organizer : {};
  const list = (key: string) => (Array.isArray(data[key]) ? data[key] as unknown[] : []).filter(record);
  let subject = "";
  if (schedule.target.kind === "dua") {
    subject = clean(list("personal").find(item => item.id === schedule.target.id)?.title, 80);
  } else if (schedule.target.kind === "collection") {
    subject = clean(list("collections").find(item => item.id === schedule.target.id)?.name, 80);
  }
  const note = clean(schedule.note, 120);
  const body = [subject, note].filter(Boolean).join(" · ");
  return { title: "Ijabah · Du’a reminder", body: body || genericReminder.body };
}

export function reminderUrl(localDay: string) {
  return validDay(localDay) ? `/calendar?date=${localDay}` : "/calendar";
}

// ---------------------------------------------------------------------------------------
// How to treat a push service's answer.
//
// A 201 means the push service ACCEPTED the message for delivery. It does not mean the
// device displayed it (the phone may be off, or the user may have muted the site). The
// delivery history therefore records "accepted", never "delivered".

export type PushOutcome = "accepted" | "expired" | "retry" | "rejected";

export function classifyPushStatus(status: number): PushOutcome {
  if (status >= 200 && status < 300) return "accepted";
  if (status === 404 || status === 410) return "expired"; // the subscription no longer exists
  if (status === 0 || status === 408 || status === 429 || status >= 500) return "retry"; // temporary
  return "rejected"; // 400, 401, 403, 413…: this request will not succeed if repeated unchanged
}

/** Exponential backoff: 1, 2, 4, 8 minutes, capped at 15. */
export function retryDelayMs(attempt: number, retryAfterSeconds?: number) {
  const backoff = Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 15 * 60_000);
  const requested = retryAfterSeconds && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds, 3600) * 1000 : 0;
  return Math.max(backoff, requested);
}
