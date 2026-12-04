// Tests for the deterministic recommendation engine.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Dua } from "../data/duas.ts";
import { duas } from "../data/duas.ts";
import type { ScheduledDua } from "../data/organizer.ts";
import {
  clockDistance, daysBetween, featuredToday, isFeatureEligible, localClock, recommend, repeatWindowDays,
  scheduleSignals, stableHash, weights, type PersonalizationInput,
} from "./personalization.ts";

// A small, fixed catalog makes each rule easy to see. Every entry is "sourced" (Arabic + quran.com link).
const dua = (id: string, categories: string[], extra: Partial<Dua> = {}): Dua => ({
  id, title: `Title ${id}`, arabic: "رَبِّ", translation: `Meaning ${id}`, category: categories[0], categories,
  reference: `Qur’an ${id}`, url: `https://quran.com/${id}`, context: "", ...extra,
});
const catalog = [
  dua("a", ["Knowledge"]),
  dua("b", ["Forgiveness"]),
  dua("c", ["Family"]),
  dua("d", ["Knowledge", "Guidance"]),
  dua("e", ["Hardship"]),
];
const base: PersonalizationInput = { catalog, today: "2026-12-03", minuteOfDay: 9 * 60 };
const ids = (list: { dua: Dua }[]) => list.map(item => item.dua.id);

test("only sourced, published du'as can be featured", () => {
  assert.equal(isFeatureEligible(catalog[0]), true);
  assert.equal(isFeatureEligible(dua("p", ["Personal prayer"], { personal: true })), false, "personal du'as");
  assert.equal(isFeatureEligible(dua("n", ["X"], { arabic: undefined })), false, "no Arabic text");
  assert.equal(isFeatureEligible(dua("u", ["X"], { url: undefined })), false, "no source link");
  assert.equal(isFeatureEligible(dua("w", ["X"], { url: "https://example.com/1" })), false, "untrusted source");
  assert.equal(isFeatureEligible(dua("x", ["X"], { reference: "Composed supplication · not from the Qur’an" })), false, "composed");
  // The real catalog: everything except the composed Ummah du'a is eligible.
  const eligible = duas.filter(isFeatureEligible);
  assert.ok(eligible.length >= 50);
  assert.ok(!eligible.some(item => item.id === "community-ummah"));
});

test("with no personal signals every du'a scores the base point, and the order is reproducible", () => {
  const first = recommend(base, 10);
  assert.deepEqual(first.map(item => item.score), [1, 1, 1, 1, 1]);
  assert.deepEqual(ids(recommend(base, 10)), ids(first), "same inputs, same order");
  // Ties are broken by a hash of (day, id): stable within a day, different across days.
  const expected = [...catalog].sort((x, y) => stableHash(`2026-12-03:${x.id}`) - stableHash(`2026-12-03:${y.id}`)).map(item => item.id);
  assert.deepEqual(ids(first), expected);
  const days = new Set(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"].map(today => recommend({ ...base, today }, 1)[0].dua.id));
  assert.ok(days.size > 1, "the top pick rotates across days");
});

test("each rule adds its documented points and explains itself", () => {
  const input: PersonalizationInput = {
    ...base,
    interests: [{ label: "Students", categories: ["Knowledge"], duaIds: [] }],
    savedIds: ["b"],
    schedules: [{ duaIds: ["c"], time: "21:00", laterToday: true }, { duaIds: ["e"], time: "09:30", laterToday: false }],
    recentlyRead: ["d"],
  };
  const byId = new Map(recommend(input, 10).map(item => [item.dua.id, item]));
  assert.equal(byId.get("a")!.score, weights.base + weights.interest + weights.relatedToReading); // Knowledge, like "d" which was read
  assert.equal(byId.get("b")!.score, weights.base + weights.saved);
  assert.equal(byId.get("c")!.score, weights.base + weights.scheduledLaterToday);
  assert.equal(byId.get("e")!.score, weights.base + weights.usualTime); // 09:30 is within 90 minutes of 09:00
  assert.equal(byId.get("d")!.score, weights.base + weights.interest, "a du'a you just read is not boosted for being read");
  assert.deepEqual(byId.get("a")!.reasons.map(reason => reason.code), ["base", "interest", "relatedToReading"]);
  assert.match(byId.get("a")!.reasons[1].text, /Students/);
  // Highest score first.
  assert.equal(recommend(input, 1)[0].dua.id, "a");
});

test("related-to-saved uses shared themes, and reading history is ignored unless opted in", () => {
  const saved = recommend({ ...base, savedIds: ["a"] }, 10);
  const d = saved.find(item => item.dua.id === "d")!;
  assert.ok(d.reasons.some(reason => reason.code === "relatedToSaved" && reason.text.includes("Knowledge")));
  const notOptedIn = recommend({ ...base, recentlyRead: null }, 10);
  assert.ok(notOptedIn.every(item => item.score === weights.base));
});

test("du'as featured in the last week wait their turn; if all were featured, the oldest comes back first", () => {
  const featured = [
    { day: "2026-12-02", id: "a" }, { day: "2026-11-30", id: "b" },
    { day: "2026-11-20", id: "c" }, // more than 7 days ago: available again
  ];
  const ranked = recommend({ ...base, featured, savedIds: ["a", "b"] }, 10);
  assert.ok(!ids(ranked).slice(0, 3).includes("a") && !ids(ranked).slice(0, 3).includes("b"), "recent picks go to the back even when saved");
  assert.deepEqual(ids(ranked).slice(3), ["b", "a"], "oldest recent pick before newest");
  assert.equal(daysBetween("2026-11-26", "2026-12-03"), repeatWindowDays);

  const everything = catalog.map((item, i) => ({ day: `2026-12-0${i + 1 > 2 ? 2 : 1}`, id: item.id }));
  const fallback = recommend({ ...base, featured: everything }, 10);
  assert.equal(fallback.length, catalog.length, "never empty just because everything was shown");
  assert.ok(["a", "b"].includes(fallback[0].dua.id), "shown on the 1st, so first in line");
});

test("today's featured du'a stays the same all day, even after the inputs change", () => {
  const morning = featuredToday(base);
  const pick = morning[0].dua.id;
  const later = featuredToday({ ...base, minuteOfDay: 20 * 60, savedIds: ["e"], featured: [{ day: base.today, id: pick }] });
  assert.equal(later[0].dua.id, pick);
  assert.equal(later[0].reasons[0].code, "earlier-today");
  assert.equal(new Set(ids(later)).size, later.length, "no duplicates among alternatives");
  // Tomorrow it moves on.
  const tomorrow = featuredToday({ ...base, today: "2026-12-04", featured: [{ day: base.today, id: pick }] });
  assert.notEqual(tomorrow[0].dua.id, pick);
});

test("an empty or fully ineligible catalog returns nothing instead of failing", () => {
  assert.deepEqual(recommend({ ...base, catalog: [] }), []);
  assert.deepEqual(featuredToday({ ...base, catalog: [] }), []);
  assert.deepEqual(recommend({ ...base, catalog: [dua("p", ["Personal prayer"], { personal: true })] }), []);
  assert.deepEqual(recommend(base, 0), []);
});

test("unknown IDs from newer versions are ignored without errors", () => {
  const ranked = recommend({
    ...base,
    savedIds: ["from-a-newer-version", "a"],
    recentlyRead: ["also-unknown"],
    featured: [{ day: "2026-12-02", id: "not-in-this-build" }],
    schedules: [{ duaIds: ["unknown-scheduled"], time: "09:00", laterToday: true }],
    interests: [{ label: "Future profile", categories: [], duaIds: ["unknown"] }],
  }, 10);
  assert.equal(ranked.length, catalog.length);
  const kept = featuredToday({ ...base, featured: [{ day: base.today, id: "withdrawn-dua" }] });
  assert.ok(catalog.some(item => item.id === kept[0].dua.id), "a withdrawn pick is replaced, not shown");
});

test("personal du'as never influence or appear in suggestions", () => {
  const secret = dua("mine", ["Very private theme"], { personal: true, title: "My private words" });
  const ranked = recommend({
    ...base, catalog: [...catalog, secret], savedIds: ["mine"], schedules: [{ duaIds: ["mine"], time: "09:00", laterToday: true }],
  }, 10);
  assert.ok(!ids(ranked).includes("mine"));
  const text = JSON.stringify(ranked.map(item => item.reasons));
  assert.ok(!text.includes("private"), "no personal text leaks into reasons");
});

test("time-zone dependent schedules: the same instant is a different local day and time in each zone", () => {
  const instant = new Date("2026-12-03T23:30:00Z");
  assert.deepEqual(localClock(instant, "America/Toronto"), { day: "2026-12-03", minuteOfDay: 18 * 60 + 30, time: "18:30" });
  assert.deepEqual(localClock(instant, "Asia/Kolkata"), { day: "2026-12-04", minuteOfDay: 5 * 60, time: "05:00" });

  const nightly: ScheduledDua = {
    id: "s1", target: { kind: "dua", id: "c" }, date: "2026-12-01", time: "21:00",
    recurrence: { frequency: "daily", weekdays: [] }, note: "", paused: false, createdAt: "2026-12-01T00:00:00Z",
  };
  const resolve = () => ["c"];
  const toronto = localClock(instant, "America/Toronto");
  const kolkata = localClock(instant, "Asia/Kolkata");
  assert.equal(scheduleSignals([nightly], resolve, toronto.day, toronto.time)[0].laterToday, true, "18:30: 21:00 is still ahead");
  assert.equal(scheduleSignals([nightly], resolve, kolkata.day, kolkata.time)[0].laterToday, true, "05:00 next day: 21:00 is ahead again");
  assert.equal(scheduleSignals([nightly], resolve, "2026-12-03", "21:30")[0].laterToday, false, "already passed");
  assert.deepEqual(scheduleSignals([{ ...nightly, paused: true }], resolve, toronto.day, toronto.time), [], "paused reminders are ignored");
  // Across a DST change (Toronto falls back on 2026-11-01) the local clock still reads correctly.
  assert.equal(localClock(new Date("2026-11-01T05:30:00Z"), "America/Toronto").time, "01:30");
  assert.equal(localClock(new Date("2026-11-01T06:30:00Z"), "America/Toronto").time, "01:30");
});

test("clock distance wraps around midnight", () => {
  assert.equal(clockDistance(23 * 60 + 30, 30), 60);
  assert.equal(clockDistance(600, 600), 0);
  assert.equal(clockDistance(0, 720), 720);
  const late = recommend({ ...base, minuteOfDay: 15, schedules: [{ duaIds: ["b"], time: "23:30", laterToday: false }] }, 1);
  assert.equal(late[0].dua.id, "b");
});
