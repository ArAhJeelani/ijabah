// My Journey: the pure logic behind the private du'a consistency journal.
//
// Everything here is plain data in, plain data out (no React, no network, no storage),
// so it can be tested exactly. The React hook (useJourney.ts) and the Supabase
// repository (journeyRepository.ts) are thin layers around these functions.
//
// The model is an EVENT LOG: each "I made du'a" tap is one Moment with its own id.
// Streaks, totals and the calendar are never stored; they are recalculated from the
// moments every time, so they can never drift out of step with the history.

export interface Moment {
  /** Random UUID made on the device. Re-sending it can never create a second moment. */
  id: string;
  /** The owner's local calendar day (YYYY-MM-DD) the moment belongs to. */
  day: string;
  /** The exact instant it was recorded, in UTC (ISO 8601). */
  recordedAt: string;
  /** The IANA time zone the owner was in when recording, e.g. "America/Toronto". */
  timeZone: string;
}

export interface Reflection {
  id: string;
  body: string;
  day: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JourneyPrefs {
  trackingEnabled: boolean;
  hideStreaks: boolean;
}

export interface JourneyState {
  moments: Moment[];
  reflections: Reflection[];
  prefs: JourneyPrefs;
}

/** A change to the journal. Signed-in changes wait in an outbox until the server confirms them. */
export type JourneyOp =
  | { kind: "add-moment"; moment: Moment }
  | { kind: "move-moment"; id: string; day: string }
  | { kind: "delete-moment"; id: string }
  | { kind: "add-reflection"; reflection: Reflection }
  | { kind: "edit-reflection"; id: string; body: string; updatedAt: string }
  | { kind: "delete-reflection"; id: string }
  | { kind: "prefs"; prefs: JourneyPrefs }
  | { kind: "delete-all" };

export const defaultPrefs: JourneyPrefs = { trackingEnabled: true, hideStreaks: false };
export const emptyJourney = (): JourneyState => ({ moments: [], reflections: [], prefs: { ...defaultPrefs } });
export const reflectionLimit = 2000;
export const momentsPerDayLimit = 50;
/** Taps closer together than this are treated as one accidental double-tap. */
export const duplicateWindowMs = 30_000;

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------
// Days and time zones

/** The device's IANA time zone, falling back to UTC when the browser does not say. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day (YYYY-MM-DD) an instant falls on in a time zone. */
export function localDay(instant: Date | number | string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find(part => part.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Calendar arithmetic on YYYY-MM-DD strings. It works in UTC on purpose: a calendar day is
 * a label, not a span of hours, so daylight saving (23- or 25-hour days) cannot skip or
 * repeat a day the way "now minus 24 hours" can.
 */
export function addDays(day: string, amount: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + amount)).toISOString().slice(0, 10);
}

export function isValidDay(day: unknown): day is string {
  return typeof day === "string" && dayPattern.test(day) && addDays(day, 0) === day;
}

// ---------------------------------------------------------------------------------------
// Streaks and summaries

export interface Streaks {
  /** Consecutive days up to today, or up to yesterday while today is still open. */
  current: number;
  longest: number;
}

/**
 * Counts consecutive LOCAL CALENDAR DAYS with at least one moment.
 * Today not being recorded yet does not break the current streak (the day is not over);
 * a missed day ends the current run but never removes any history or the longest run.
 */
export function calculateStreaks(days: Iterable<string>, today: string): Streaks {
  const unique = [...new Set(days)].filter(day => day <= today).sort();
  const recorded = new Set(unique);
  let longest = 0;
  let run = 0;
  let previous = "";
  for (const day of unique) {
    run = previous && addDays(previous, 1) === day ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  let current = 0;
  let cursor = recorded.has(today) ? today : addDays(today, -1);
  while (recorded.has(cursor)) {
    current++;
    cursor = addDays(cursor, -1);
  }
  return { current, longest };
}

export interface JourneySummary extends Streaks {
  total: number;
  uniqueDays: number;
  /** Moments per local day. */
  byDay: Map<string, Moment[]>;
  today: Moment[];
  recent: Moment[];
}

export function summarize(state: JourneyState, today: string): JourneySummary {
  const byDay = new Map<string, Moment[]>();
  for (const moment of sortMoments(state.moments)) {
    const list = byDay.get(moment.day);
    if (list) list.push(moment);
    else byDay.set(moment.day, [moment]);
  }
  return {
    ...calculateStreaks(byDay.keys(), today),
    total: state.moments.length,
    uniqueDays: byDay.size,
    byDay,
    today: byDay.get(today) ?? [],
    recent: sortMoments(state.moments).reverse().slice(0, 8),
  };
}

const sortMoments = (moments: readonly Moment[]) =>
  [...moments].sort((a, b) => a.day.localeCompare(b.day) || a.recordedAt.localeCompare(b.recordedAt));

// ---------------------------------------------------------------------------------------
// Recording

export type RecordResult =
  | { status: "recorded"; op: JourneyOp }
  | { status: "duplicate" }
  | { status: "disabled" }
  | { status: "invalid"; reason: string };

/**
 * Plans recording one du'a moment. `day` defaults to today where the owner is; passing an
 * earlier day lets the owner add a moment they forgot to record. Nothing is ever inferred:
 * a moment exists only because the owner asked for it.
 */
export function planMoment(state: JourneyState, options: {
  id: string; now: Date; timeZone: string; day?: string;
}): RecordResult {
  if (!state.prefs.trackingEnabled) return { status: "disabled" };
  const today = localDay(options.now, options.timeZone);
  const day = options.day ?? today;
  if (!isValidDay(day)) return { status: "invalid", reason: "That date is not valid." };
  if (day > today) return { status: "invalid", reason: "A moment can’t belong to a day that hasn’t come yet." };
  if (state.moments.some(moment => moment.id === options.id)) return { status: "duplicate" };
  if (state.moments.filter(moment => moment.day === day).length >= momentsPerDayLimit)
    return { status: "invalid", reason: "That day already has many moments recorded." };
  // A second tap within a few seconds is almost always the same moment tapped twice.
  const now = options.now.getTime();
  if (state.moments.some(moment => moment.day === day && Math.abs(now - Date.parse(moment.recordedAt)) < duplicateWindowMs))
    return { status: "duplicate" };
  return {
    status: "recorded",
    op: { kind: "add-moment", moment: { id: options.id, day, recordedAt: options.now.toISOString(), timeZone: options.timeZone } },
  };
}

// ---------------------------------------------------------------------------------------
// Applying changes

/**
 * Applies one change. Every operation is idempotent (applying it twice gives the same
 * result as once), which is what makes retrying after a lost connection safe.
 */
export function applyOp(state: JourneyState, op: JourneyOp): JourneyState {
  switch (op.kind) {
    case "add-moment":
      return state.moments.some(moment => moment.id === op.moment.id)
        ? state : { ...state, moments: [...state.moments, op.moment] };
    case "move-moment":
      return { ...state, moments: state.moments.map(moment => moment.id === op.id ? { ...moment, day: op.day } : moment) };
    case "delete-moment":
      return { ...state, moments: state.moments.filter(moment => moment.id !== op.id) };
    case "add-reflection":
      return state.reflections.some(reflection => reflection.id === op.reflection.id)
        ? state : { ...state, reflections: [...state.reflections, op.reflection] };
    case "edit-reflection":
      return {
        ...state,
        reflections: state.reflections.map(reflection => reflection.id === op.id
          ? { ...reflection, body: op.body, updatedAt: op.updatedAt } : reflection),
      };
    case "delete-reflection":
      return { ...state, reflections: state.reflections.filter(reflection => reflection.id !== op.id) };
    case "prefs":
      return { ...state, prefs: { ...op.prefs } };
    case "delete-all":
      return emptyJourney();
  }
}

export const applyOps = (state: JourneyState, ops: readonly JourneyOp[]) => ops.reduce(applyOp, state);

export function cleanReflection(body: string): string | null {
  const text = body.trim();
  return text && text.length <= reflectionLimit ? text : null;
}

// ---------------------------------------------------------------------------------------
// Guest data on this device, and moving it into an account

export const guestJourneyKey = "ijabah.journey.v1:guest";
export const outboxKey = (owner: string) => `ijabah.journey-outbox.v1:account:${owner}`;

function isMoment(value: unknown): value is Moment {
  const moment = value as Moment;
  return !!moment && typeof moment === "object" && uuidPattern.test(String(moment.id)) && isValidDay(moment.day)
    && typeof moment.recordedAt === "string" && !Number.isNaN(Date.parse(moment.recordedAt))
    && typeof moment.timeZone === "string" && isTimeZone(moment.timeZone);
}

function isReflection(value: unknown): value is Reflection {
  const reflection = value as Reflection;
  return !!reflection && typeof reflection === "object" && uuidPattern.test(String(reflection.id))
    && typeof reflection.body === "string" && cleanReflection(reflection.body) === reflection.body
    && (reflection.day === null || isValidDay(reflection.day))
    && typeof reflection.createdAt === "string" && typeof reflection.updatedAt === "string";
}

/** Reads stored journal data defensively: anything malformed is dropped, never trusted. */
export function parseJourney(raw: string | null): JourneyState {
  if (!raw) return emptyJourney();
  try {
    const value = JSON.parse(raw) as Partial<JourneyState>;
    const moments = Array.isArray(value.moments) ? value.moments.filter(isMoment) : [];
    const reflections = Array.isArray(value.reflections) ? value.reflections.filter(isReflection) : [];
    const prefs = value.prefs && typeof value.prefs === "object" ? value.prefs : defaultPrefs;
    return {
      moments: [...new Map(moments.map(moment => [moment.id, moment])).values()],
      reflections: [...new Map(reflections.map(reflection => [reflection.id, reflection])).values()],
      prefs: {
        trackingEnabled: prefs.trackingEnabled !== false,
        hideStreaks: prefs.hideStreaks === true,
      },
    };
  } catch {
    return emptyJourney();
  }
}

export function parseOutbox(raw: string | null): JourneyOp[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value.filter(isOp) : [];
  } catch {
    return [];
  }
}

function isOp(value: unknown): value is JourneyOp {
  const op = value as JourneyOp;
  if (!op || typeof op !== "object") return false;
  switch (op.kind) {
    case "add-moment": return isMoment(op.moment);
    case "move-moment": return uuidPattern.test(String(op.id)) && isValidDay(op.day);
    case "delete-moment": case "delete-reflection": return uuidPattern.test(String(op.id));
    case "add-reflection": return isReflection(op.reflection);
    case "edit-reflection": return uuidPattern.test(String(op.id)) && typeof op.body === "string" && cleanReflection(op.body) === op.body;
    case "prefs": return !!op.prefs && typeof op.prefs.trackingEnabled === "boolean" && typeof op.prefs.hideStreaks === "boolean";
    case "delete-all": return true;
    default: return false;
  }
}

export const hasJourneyData = (state: JourneyState) => state.moments.length > 0 || state.reflections.length > 0;

/**
 * The operations that copy a guest journal into an account. Moments and reflections the
 * account already has (same id) are skipped, so importing twice changes nothing.
 * Settings already chosen on the account are kept; the guest's settings are not imported.
 */
export function migrationOps(account: JourneyState, guest: JourneyState): JourneyOp[] {
  const moments = new Set(account.moments.map(moment => moment.id));
  const reflections = new Set(account.reflections.map(reflection => reflection.id));
  return [
    ...guest.moments.filter(moment => !moments.has(moment.id)).map(moment => ({ kind: "add-moment", moment }) as const),
    ...guest.reflections.filter(reflection => !reflections.has(reflection.id))
      .map(reflection => ({ kind: "add-reflection", reflection }) as const),
  ];
}

/** The owner's own copy of their journal, for download. */
export function exportJourney(state: JourneyState, exportedAt: Date): string {
  return JSON.stringify({
    app: "Ijabah",
    kind: "my-journey",
    version: 1,
    exportedAt: exportedAt.toISOString(),
    note: "Self-recorded du’a moments and private reflections. These reflect what you chose to record, not religious merit or acceptance.",
    moments: sortMoments(state.moments),
    reflections: state.reflections,
    prefs: state.prefs,
  }, null, 2);
}
