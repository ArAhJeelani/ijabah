// Integration tests for the Today dashboard: how it connects the recommendation engine to
// the organizer (My Du'as), My Journey, and its own private preferences.
import assert from "node:assert/strict";
import { test } from "node:test";
import { duas } from "../data/duas.ts";
import { decodeCloudPayload } from "./cloudProtocol.ts";
import { commitOrganizerStorage, readOrganizerStorage } from "./organizerBackup.ts";
import { emptyData, resolveDuaIds, storageKey, toggleSavedDua } from "./organizerStorage.ts";
import { featuredToday } from "./personalization.ts";
import { applyOps, emptyJourney, guestJourneyKey, outboxKey, parseOutbox, planMoment, summarize } from "./journey.ts";
import { emptyTodayPrefs, featuredLimit, parseTodayPrefs, storeTodayPrefs, todayPrefsKey, withFeatured } from "./todayPrefs.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}
const now = "2026-12-03T14:00:00.000Z";

test("saving the featured du'a goes through the organizer and survives refresh and sign-in on another device", () => {
  const [pick] = featuredToday({ catalog: duas, today: "2026-12-03", minuteOfDay: 600 });
  assert.ok(pick, "the real catalog always yields a pick");

  // Guest: save, write to localStorage, then "refresh" by reading it back.
  const storage = memoryStorage();
  const saved = toggleSavedDua(emptyData(), pick.dua.id, now);
  assert.equal(commitOrganizerStorage(() => storage, null, saved).status, "ready");
  const reloaded = readOrganizerStorage(() => storage, duas);
  assert.equal(reloaded.status, "ready");
  assert.deepEqual(reloaded.data.ids, [pick.dua.id]);
  assert.equal(reloaded.data.savedAt[pick.dua.id], now);

  // Signed in: the same data goes to Supabase as a payload and comes back on another device.
  const otherDevice = decodeCloudPayload(JSON.parse(JSON.stringify(saved)), duas);
  assert.deepEqual(resolveDuaIds(otherDevice.ids, duas).map(dua => dua.id), [pick.dua.id]);

  // Saving makes it count as "saved" for tomorrow's suggestions, but today's pick does not change.
  const later = featuredToday({ catalog: duas, today: "2026-12-03", minuteOfDay: 900, savedIds: saved.ids, featured: [{ day: "2026-12-03", id: pick.dua.id }] });
  assert.equal(later[0].dua.id, pick.dua.id);
  assert.ok(later[0].reasons.some(reason => reason.code === "saved"));

  // Pressing the button again removes it.
  assert.deepEqual(toggleSavedDua(saved, pick.dua.id, now).ids, []);
});

test("saving keeps du'a IDs this build does not know", () => {
  const fromNewerVersion = { ...emptyData(), ids: ["published-next-year"], savedAt: { "published-next-year": now } };
  const next = toggleSavedDua(fromNewerVersion, "knowledge", now);
  assert.deepEqual(next.ids, ["published-next-year", "knowledge"]);
  assert.equal(next.savedAt["published-next-year"], now);
  assert.deepEqual(resolveDuaIds(next.ids, duas).map(dua => dua.id), ["knowledge"], "hidden, not removed");
  assert.equal(toggleSavedDua(next, "__proto__", now), next, "impossible IDs are refused");
});

test("dashboard preferences are separate for guests and each account", () => {
  assert.equal(todayPrefsKey(), "ijabah.today.v1:guest");
  assert.equal(todayPrefsKey("user-1"), "ijabah.today.v1:account:user-1");
  assert.notEqual(todayPrefsKey("user-1"), todayPrefsKey("user-2"));
  const storage = memoryStorage();
  storeTodayPrefs(storage, todayPrefsKey("user-1"), { useReadingHistory: true, featured: [{ day: "2026-12-03", id: "knowledge" }] });
  // Signing out: the guest view reads its own, empty key.
  assert.deepEqual(parseTodayPrefs(storage.getItem(todayPrefsKey())), emptyTodayPrefs());
  // Signing back in restores the account's own copy.
  assert.equal(parseTodayPrefs(storage.getItem(todayPrefsKey("user-1"))).useReadingHistory, true);
});

test("reading history is opt-in, and the stored prefs hold only IDs and dates", () => {
  assert.equal(emptyTodayPrefs().useReadingHistory, false);
  const prefs = withFeatured(emptyTodayPrefs(), "2026-12-03", "knowledge");
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(prefs))).sort(), ["featured", "useReadingHistory"]);
  assert.deepEqual(Object.keys(prefs.featured[0]).sort(), ["day", "id"]);
});

test("featured history is idempotent, capped, and defensive about bad data", () => {
  const once = withFeatured(emptyTodayPrefs(), "2026-12-03", "a");
  assert.equal(withFeatured(once, "2026-12-03", "a"), once, "same day and du'a: no change");
  let many = emptyTodayPrefs();
  for (let i = 0; i < featuredLimit + 10; i++) many = withFeatured(many, `2026-0${1 + (i % 9)}-1${i % 10}`, `id-${i}`);
  assert.equal(many.featured.length, featuredLimit);
  assert.equal(many.featured.at(-1)!.id, `id-${featuredLimit + 9}`, "oldest entries drop first");

  assert.deepEqual(parseTodayPrefs("{not json"), emptyTodayPrefs());
  assert.deepEqual(parseTodayPrefs("null"), emptyTodayPrefs());
  assert.deepEqual(parseTodayPrefs(JSON.stringify({
    useReadingHistory: "yes",
    featured: [{ day: "2026-02-30", id: "a" }, { day: "2026-12-03", id: "" }, null, { day: "2026-12-03", id: "future-id", extra: "x" }],
  })), { useReadingHistory: false, featured: [{ day: "2026-12-03", id: "future-id" }] }, "invalid dates dropped; unknown IDs kept");
});

test("when storage is unavailable the dashboard still works and reports the failure", () => {
  const prefs = withFeatured(emptyTodayPrefs(), "2026-12-03", "a");
  assert.equal(storeTodayPrefs(null, todayPrefsKey(), prefs), false);
  assert.equal(storeTodayPrefs({ setItem() { throw new Error("QuotaExceededError"); } }, todayPrefsKey(), prefs), false);
  assert.equal(storeTodayPrefs(memoryStorage(), todayPrefsKey(), prefs), true);
});

test("recording a moment from the dashboard offline queues it and replays it exactly once", () => {
  const owner = "user-1";
  const storage = memoryStorage();
  const state = emptyJourney();
  const result = planMoment(state, { id: "00000000-0000-4000-8000-000000000001", now: new Date(now), timeZone: "America/Toronto" });
  assert.equal(result.status, "recorded");
  if (result.status !== "recorded") return;
  // Offline: the op waits in the outbox on this device.
  storage.setItem(outboxKey(owner), JSON.stringify([result.op]));
  const queued = parseOutbox(storage.getItem(outboxKey(owner)));
  const shown = applyOps(state, queued);
  assert.equal(summarize(shown, "2026-12-03").today.length, 1, "shown immediately");
  // Pressing again within seconds is recognized as a double tap.
  assert.equal(planMoment(shown, { id: "00000000-0000-4000-8000-000000000002", now: new Date(now), timeZone: "America/Toronto" }).status, "duplicate");
  // Back online: the server confirms it; replaying the same op on top changes nothing.
  assert.deepEqual(applyOps(shown, queued), shown);
  // A signed-in person's outbox is never mixed with the guest journal.
  assert.equal(storage.getItem(guestJourneyKey), null);
});
