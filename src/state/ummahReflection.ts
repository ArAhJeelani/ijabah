// The private "I made du’a" moment in The Ummah Corner.
//
// Deliberately minimal: it remembers only the DATE you last made du’a for each community,
// on this device. No counts, streaks, totals or rankings are kept or shown, nothing is
// sent to a server, and it can be cleared at any time. Its only purpose is a quiet
// "You last remembered Sudan on 3 December" so the page can meet you where you left off.
import type { CommunityId } from "../data/ummahCorner.ts";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export type Remembered = Partial<Record<CommunityId, string>>;

const prefix = "ijabah.ummah-remembered.v1";
const ids: readonly CommunityId[] = ["palestine", "sudan", "congo"];
const day = /^\d{4}-\d{2}-\d{2}$/;

/** Kept per account (or guest) on this device, like reading history. */
export const rememberedKey = (owner?: string) => `${prefix}:${owner ? `account:${owner}` : "guest"}`;

export function readRemembered(storage: Storage | null, key: string): Remembered {
  try {
    const raw = storage?.getItem(key);
    const value: unknown = raw ? JSON.parse(raw) : {};
    const result: Remembered = {};
    if (value && typeof value === "object") {
      for (const id of ids) {
        const date = (value as Record<string, unknown>)[id];
        if (typeof date === "string" && day.test(date)) result[id] = date;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function recordRemembered(storage: Storage | null, key: string, community: CommunityId, date: string): Remembered {
  const next = { ...readRemembered(storage, key), [community]: date };
  try { storage?.setItem(key, JSON.stringify(next)); } catch { /* Still acknowledged for this visit. */ }
  return next;
}

export function clearRemembered(storage: Storage | null, key: string): Remembered {
  try { storage?.removeItem(key); } catch { /* Nothing stored. */ }
  return {};
}
