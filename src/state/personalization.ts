// Deterministic du'a personalization.
//
// Given the same inputs, this module always returns the same ranking: no randomness, no
// network, no model. Every point a du'a earns is recorded as a "reason", so the interface
// can say exactly why it was suggested, and tests can check each rule on its own.
//
// It only ever CHOOSES from the published catalog. It never writes, edits, or combines
// religious text, and it never considers personal du'as or unreviewed research candidates
// (those are not in the app bundle at all; only research/manage.py publish adds du'as).
import type { Dua } from "../data/duas.ts";
import type { ScheduledDua } from "../data/organizer.ts";
import { nextOccurrence } from "../utils/schedules.ts";

// ---------------------------------------------------------------------------------------
// Inputs

/** A theme the person chose explicitly, e.g. a Du'a Profile they follow. */
export interface Interest {
  label: string;
  categories: readonly string[];
  duaIds: readonly string[];
}

/** One du'a the dashboard has already shown as "featured", on a local calendar day. */
export interface FeaturedEntry {
  day: string;
  id: string;
}

/** What a reminder tells the engine: which du'as, at what local clock time, and whether it is still to come today. */
export interface ScheduleSignal {
  duaIds: readonly string[];
  time: string; // "HH:MM", local wall-clock time
  laterToday: boolean;
}

export interface PersonalizationInput {
  catalog: readonly Dua[];
  /** Local calendar day, YYYY-MM-DD, in the device's time zone. */
  today: string;
  /** Minutes since local midnight (0 to 1439). */
  minuteOfDay: number;
  savedIds?: readonly string[];
  interests?: readonly Interest[];
  /** Recently read du'a IDs, newest first. Pass null when the person has not opted in. */
  recentlyRead?: readonly string[] | null;
  featured?: readonly FeaturedEntry[];
  schedules?: readonly ScheduleSignal[];
}

// ---------------------------------------------------------------------------------------
// Rules

/** Points for each rule. Change these to tune the engine; the tests describe the intent. */
export const weights = {
  base: 1,
  interest: 3,
  scheduledLaterToday: 2.5,
  saved: 2,
  relatedToSaved: 1.5,
  usualTime: 1.5,
  relatedToReading: 1,
} as const;

/** A du'a featured within this many days is not featured again while others are available. */
export const repeatWindowDays = 7;
/** How close (in minutes, either side) a reminder must be to count as "around this time". */
export const usualTimeWindow = 90;

export type ReasonCode = keyof typeof weights | "earlier-today";
export interface Reason {
  code: ReasonCode;
  points: number;
  text: string;
}
export interface Recommendation {
  dua: Dua;
  score: number;
  reasons: Reason[];
}

const trustedSource = /^https:\/\/(?:quran\.com|sunnah\.com)\//;

/**
 * Whether a du'a may be featured: a published, sourced supplication with Arabic text and a
 * link to Quran.com or Sunnah.com. Personal du'as and composed supplications are never featured.
 */
export function isFeatureEligible(dua: Dua): boolean {
  return dua.personal !== true &&
    Boolean(dua.arabic?.trim()) &&
    Boolean(dua.translation?.trim()) &&
    typeof dua.url === "string" && trustedSource.test(dua.url) &&
    !/composed/i.test(dua.reference);
}

export const categoriesOf = (dua: Dua) => dua.categories ?? [dua.category];

/** FNV-1a: a tiny, fast, well-spread string hash. Used only to break ties reproducibly. */
export function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). Calendar arithmetic, safe across DST. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** Distance between two clock times, going round midnight if that is shorter (23:30 is 60 minutes from 00:30). */
export function clockDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 1440;
  return Math.min(d, 1440 - d);
}

// ---------------------------------------------------------------------------------------
// Scoring

/** Scores one du'a. Exported so tests (and you) can inspect a single decision. */
export function scoreDua(dua: Dua, context: ScoringContext): Recommendation {
  const reasons: Reason[] = [{ code: "base", points: weights.base, text: "A sourced du’a from the library" }];
  const themes = categoriesOf(dua);

  const interest = context.interests.find(item => item.duaIds.includes(dua.id)) ??
    context.interests.find(item => item.categories.some(category => themes.includes(category)));
  if (interest) reasons.push({ code: "interest", points: weights.interest, text: `Fits “${interest.label}”, a profile you follow` });

  if (context.laterToday.has(dua.id)) {
    reasons.push({ code: "scheduledLaterToday", points: weights.scheduledLaterToday, text: "You planned to return to this later today" });
  }

  if (context.saved.has(dua.id)) {
    reasons.push({ code: "saved", points: weights.saved, text: "Saved in My Du’as" });
  } else {
    const shared = themes.find(category => context.savedThemes.has(category));
    if (shared) reasons.push({ code: "relatedToSaved", points: weights.relatedToSaved, text: `Shares the theme “${shared}” with du’as you saved` });
  }

  if (context.usualTime.has(dua.id)) {
    reasons.push({ code: "usualTime", points: weights.usualTime, text: "You usually return to this around this time of day" });
  }

  const read = themes.find(category => context.readingThemes.has(category));
  if (read && !context.recentlyRead.has(dua.id)) {
    reasons.push({ code: "relatedToReading", points: weights.relatedToReading, text: `Related to “${read}”, which you read recently` });
  }

  return { dua, score: reasons.reduce((sum, reason) => sum + reason.points, 0), reasons };
}

export interface ScoringContext {
  interests: readonly Interest[];
  saved: ReadonlySet<string>;
  savedThemes: ReadonlySet<string>;
  recentlyRead: ReadonlySet<string>;
  readingThemes: ReadonlySet<string>;
  laterToday: ReadonlySet<string>;
  usualTime: ReadonlySet<string>;
}

/** Turns raw inputs into lookup sets once, so scoring each du'a is constant time. */
export function scoringContext(input: PersonalizationInput, byId: ReadonlyMap<string, Dua>): ScoringContext {
  // IDs this build does not know (saved by a newer version) are simply skipped here.
  const known = (ids: readonly string[] | null | undefined) => (ids ?? []).flatMap(id => {
    const dua = byId.get(id);
    return dua ? [dua] : [];
  });
  const saved = known(input.savedIds);
  const reading = known(input.recentlyRead?.slice(0, 10));
  const laterToday = new Set<string>();
  const usualTime = new Set<string>();
  for (const signal of input.schedules ?? []) {
    const near = clockDistance(minutes(signal.time), input.minuteOfDay) <= usualTimeWindow;
    for (const id of signal.duaIds) {
      if (signal.laterToday) laterToday.add(id);
      if (near) usualTime.add(id);
    }
  }
  return {
    interests: input.interests ?? [],
    saved: new Set(saved.map(dua => dua.id)),
    savedThemes: new Set(saved.flatMap(categoriesOf)),
    recentlyRead: new Set(reading.map(dua => dua.id)),
    readingThemes: new Set(reading.flatMap(categoriesOf)),
    laterToday,
    usualTime,
  };
}

/** Higher score first; equal scores are ordered by a hash of (day, id), which changes daily but is reproducible. */
function rank(list: Recommendation[], today: string) {
  const tie = new Map(list.map(item => [item.dua.id, stableHash(`${today}:${item.dua.id}`)]));
  return list.sort((a, b) =>
    b.score - a.score || tie.get(a.dua.id)! - tie.get(b.dua.id)! || a.dua.id.localeCompare(b.dua.id));
}

/**
 * Ranks eligible du'as for today. Du'as featured within the repeat window are left out
 * while anything else is available; if everything was featured recently, the ones shown
 * longest ago come first.
 */
export function recommend(input: PersonalizationInput, limit = 5): Recommendation[] {
  const eligible = input.catalog.filter(isFeatureEligible);
  if (!eligible.length || limit <= 0) return [];
  const byId = new Map(eligible.map(dua => [dua.id, dua]));
  const context = scoringContext(input, byId);

  const lastShown = new Map<string, string>();
  for (const { day, id } of input.featured ?? []) {
    if (day < input.today && (lastShown.get(id) ?? "") < day) lastShown.set(id, day);
  }
  const recent = (id: string) => {
    const day = lastShown.get(id);
    return day !== undefined && daysBetween(day, input.today) <= repeatWindowDays;
  };

  const scored = eligible.map(dua => scoreDua(dua, context));
  const fresh = rank(scored.filter(item => !recent(item.dua.id)), input.today);
  const stale = scored.filter(item => recent(item.dua.id))
    .sort((a, b) => lastShown.get(a.dua.id)!.localeCompare(lastShown.get(b.dua.id)!) || b.score - a.score || a.dua.id.localeCompare(b.dua.id));
  return [...fresh, ...stale].slice(0, limit);
}

/**
 * Today's featured du'a and a few alternatives. Once a du'a is featured on a day it stays
 * featured for the rest of that day (refreshing or saving it doesn't change the pick).
 */
export function featuredToday(input: PersonalizationInput, alternatives = 4): Recommendation[] {
  const earlier = (input.featured ?? []).find(entry => entry.day === input.today);
  const kept = earlier && input.catalog.find(dua => dua.id === earlier.id && isFeatureEligible(dua));
  const ranking = recommend(input, alternatives + 1 + (kept ? 1 : 0));
  if (!kept) return ranking.slice(0, alternatives + 1);
  const context = scoringContext(input, new Map(input.catalog.filter(isFeatureEligible).map(dua => [dua.id, dua])));
  const pick = scoreDua(kept, context);
  pick.reasons.unshift({ code: "earlier-today", points: 0, text: "Today’s du’a, chosen when you first opened this page" });
  return [pick, ...ranking.filter(item => item.dua.id !== kept.id)].slice(0, alternatives + 1);
}

// ---------------------------------------------------------------------------------------
// Turning app state into inputs

/** The local calendar day and minute of an instant in a given IANA time zone. */
export function localClock(instant: Date, timeZone: string): { day: string; minuteOfDay: number; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instant).map(part => [part.type, part.value]));
  const time = `${parts.hour}:${parts.minute}`;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minuteOfDay: minutes(time), time };
}

/**
 * Converts saved schedules into signals. `idsFor` resolves a schedule's target (a du'a,
 * collection, or profile) to du'a IDs the same way the organizer does.
 */
export function scheduleSignals(
  schedules: readonly ScheduledDua[],
  idsFor: (schedule: ScheduledDua) => readonly string[],
  today: string,
  time: string,
): ScheduleSignal[] {
  return schedules.filter(schedule => !schedule.paused).map(schedule => ({
    duaIds: idsFor(schedule),
    time: schedule.time,
    laterToday: nextOccurrence(schedule, today, time) === today,
  }));
}
