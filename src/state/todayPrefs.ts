// The dashboard's own small store. It holds only du'a IDs and dates, never prayer text,
// and stays in this browser: one copy for guests and a separate copy per account, so
// signing out never shows one person's history to another.
import { isValidDay } from "./journey.ts";
import type { FeaturedEntry } from "./personalization.ts";

export interface TodayPrefs {
  /** Opt-in: let recently read du'as shape suggestions. Off until the person turns it on. */
  useReadingHistory: boolean;
  /** Du'as already featured, oldest first. Unknown IDs are kept for newer app versions. */
  featured: FeaturedEntry[];
}

export const featuredLimit = 60;
export const todayPrefsKey = (owner?: string) => `ijabah.today.v1:${owner ? `account:${owner}` : "guest"}`;
export const emptyTodayPrefs = (): TodayPrefs => ({ useReadingHistory: false, featured: [] });

const validId = (id: unknown): id is string => typeof id === "string" && id.trim() !== "" && id.length <= 128;

export function parseTodayPrefs(raw: string | null): TodayPrefs {
  if (!raw) return emptyTodayPrefs();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return emptyTodayPrefs();
  }
  if (!value || typeof value !== "object") return emptyTodayPrefs();
  const stored = value as Partial<TodayPrefs>;
  const featured = Array.isArray(stored.featured)
    ? stored.featured.filter((entry): entry is FeaturedEntry =>
      Boolean(entry) && isValidDay(entry.day) && validId(entry.id)).map(({ day, id }) => ({ day, id }))
    : [];
  return { useReadingHistory: stored.useReadingHistory === true, featured: featured.slice(-featuredLimit) };
}

/** Writes the prefs; returns false (and changes nothing else) when storage is missing, full or blocked. */
export function storeTodayPrefs(storage: Pick<Storage, "setItem"> | null, key: string, prefs: TodayPrefs): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/** Adds a featured du'a for a day. Adding the same pair twice changes nothing (returns the same object). */
export function withFeatured(prefs: TodayPrefs, day: string, id: string): TodayPrefs {
  if (prefs.featured.some(entry => entry.day === day && entry.id === id)) return prefs;
  return { ...prefs, featured: [...prefs.featured, { day, id }].slice(-featuredLimit) };
}
