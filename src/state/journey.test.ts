import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays, applyOp, applyOps, calculateStreaks, emptyJourney, exportJourney, localDay, migrationOps,
  parseJourney, parseOutbox, planMoment, summarize, type JourneyOp, type JourneyState, type Moment,
} from "./journey.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const moment = (n: number, day: string, recordedAt = `${day}T12:00:00.000Z`, timeZone = "UTC"): Moment =>
  ({ id: id(n), day, recordedAt, timeZone });
const withMoments = (...moments: Moment[]): JourneyState => ({ ...emptyJourney(), moments });

test("streaks count local calendar days and an unrecorded today does not break them", () => {
  assert.deepEqual(calculateStreaks([], "2026-12-03"), { current: 0, longest: 0 });
  assert.deepEqual(calculateStreaks(["2026-12-01", "2026-12-02", "2026-12-03"], "2026-12-03"), { current: 3, longest: 3 });
  // Today is not over yet: yesterday's run still counts.
  assert.deepEqual(calculateStreaks(["2026-12-01", "2026-12-02"], "2026-12-03"), { current: 2, longest: 2 });
  // A missed day ends the current run but keeps the longest run and all history.
  assert.deepEqual(calculateStreaks(["2026-11-20", "2026-11-21", "2026-11-22", "2026-12-01"], "2026-12-03"), { current: 0, longest: 3 });
  // Several moments on one day count once; order does not matter.
  assert.deepEqual(calculateStreaks(["2026-12-03", "2026-12-02", "2026-12-03"], "2026-12-03"), { current: 2, longest: 2 });
  // Across month, year and leap-day boundaries.
  assert.deepEqual(calculateStreaks(["2027-12-31", "2028-01-01", "2028-02-28", "2028-02-29", "2028-03-01"], "2028-03-01"), { current: 3, longest: 3 });
});

test("calendar arithmetic is not fooled by daylight saving changes", () => {
  // Toronto springs forward on 2026-03-08 (a 23-hour day) and falls back on 2026-11-01 (25 hours).
  assert.equal(addDays("2026-03-07", 1), "2026-03-08");
  assert.equal(addDays("2026-03-08", 1), "2026-03-09");
  assert.equal(addDays("2026-11-01", -1), "2026-10-31");
  const days = ["2026-03-07", "2026-03-08", "2026-03-09", "2026-10-31", "2026-11-01", "2026-11-02"];
  assert.deepEqual(calculateStreaks(days.slice(0, 3), "2026-03-09"), { current: 3, longest: 3 });
  assert.deepEqual(calculateStreaks(days.slice(3), "2026-11-02"), { current: 3, longest: 3 });
  // Late-night moments either side of the change land on the right local day.
  assert.equal(localDay("2026-03-08T04:59:00Z", "America/Toronto"), "2026-03-07"); // 23:59 EST
  assert.equal(localDay("2026-03-09T03:59:00Z", "America/Toronto"), "2026-03-08"); // 23:59 EDT
  assert.equal(localDay("2026-11-02T04:59:00Z", "America/Toronto"), "2026-11-01"); // 23:59 EST
});

test("the same instant belongs to the day where the person was", () => {
  const instant = "2026-12-03T02:30:00Z";
  assert.equal(localDay(instant, "UTC"), "2026-12-03");
  assert.equal(localDay(instant, "America/Los_Angeles"), "2026-12-02");
  assert.equal(localDay(instant, "Asia/Kolkata"), "2026-12-03");
  assert.equal(localDay("2026-12-03T23:30:00Z", "Pacific/Kiritimati"), "2026-12-04"); // UTC+14
  // A moment keeps the day it was recorded on even if the person later travels.
  const state = withMoments(moment(1, localDay(instant, "America/Los_Angeles"), instant, "America/Los_Angeles"));
  assert.deepEqual(summarize(state, "2026-12-03").byDay.get("2026-12-02")?.map(m => m.id), [id(1)]);
});

test("repeated taps record one moment, while deliberate later moments are kept", () => {
  const now = new Date("2026-12-03T15:00:00Z");
  let state = emptyJourney();
  const first = planMoment(state, { id: id(1), now, timeZone: "UTC" });
  assert.equal(first.status, "recorded");
  if (first.status === "recorded") state = applyOp(state, first.op);
  // Same tap re-sent (same id) and a quick double-tap (new id, seconds later) are both ignored.
  assert.equal(planMoment(state, { id: id(1), now, timeZone: "UTC" }).status, "duplicate");
  assert.equal(planMoment(state, { id: id(2), now: new Date(now.getTime() + 2_000), timeZone: "UTC" }).status, "duplicate");
  // Applying the same operation twice changes nothing.
  if (first.status === "recorded") assert.equal(applyOp(state, first.op), state);
  const later = planMoment(state, { id: id(3), now: new Date(now.getTime() + 3 * 60 * 60_000), timeZone: "UTC" });
  assert.equal(later.status, "recorded");
  if (later.status === "recorded") state = applyOp(state, later.op);
  const summary = summarize(state, "2026-12-03");
  assert.equal(summary.total, 2);
  assert.equal(summary.uniqueDays, 1);
  assert.equal(summary.current, 1);
});

test("moments can be added for past days, never future ones, and not while tracking is off", () => {
  const now = new Date("2026-12-03T15:00:00Z");
  assert.equal(planMoment(emptyJourney(), { id: id(1), now, timeZone: "UTC", day: "2026-12-01" }).status, "recorded");
  assert.equal(planMoment(emptyJourney(), { id: id(1), now, timeZone: "UTC", day: "2026-12-04" }).status, "invalid");
  assert.equal(planMoment(emptyJourney(), { id: id(1), now, timeZone: "UTC", day: "2026-02-30" }).status, "invalid");
  // Already 4 December in Kiritimati: that is "today" there.
  assert.equal(planMoment(emptyJourney(), { id: id(1), now: new Date("2026-12-03T23:00:00Z"), timeZone: "Pacific/Kiritimati", day: "2026-12-04" }).status, "recorded");
  const off: JourneyState = { ...emptyJourney(), prefs: { trackingEnabled: false, hideStreaks: false } };
  assert.equal(planMoment(off, { id: id(1), now, timeZone: "UTC" }).status, "disabled");
});

test("owners can correct and delete moments without touching the rest of their history", () => {
  let state = withMoments(moment(1, "2026-12-01"), moment(2, "2026-12-02"), moment(3, "2026-12-03"));
  state = applyOp(state, { kind: "move-moment", id: id(2), day: "2026-11-30" });
  assert.deepEqual(calculateStreaks(state.moments.map(m => m.day), "2026-12-03"), { current: 1, longest: 2 });
  state = applyOp(state, { kind: "delete-moment", id: id(3) });
  state = applyOp(state, { kind: "delete-moment", id: id(3) }); // deleting twice is harmless
  assert.deepEqual(state.moments.map(m => m.id), [id(1), id(2)]);
  assert.equal(summarize(state, "2026-12-03").total, 2);
});

test("reflections can be written, edited and deleted", () => {
  const reflection = { id: id(9), body: "A quiet morning.", day: "2026-12-03", createdAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z" };
  let state = applyOps(emptyJourney(), [
    { kind: "add-reflection", reflection },
    { kind: "add-reflection", reflection },
    { kind: "edit-reflection", id: id(9), body: "A quiet, grateful morning.", updatedAt: "2026-12-03T11:00:00Z" },
  ]);
  assert.equal(state.reflections.length, 1);
  assert.equal(state.reflections[0].body, "A quiet, grateful morning.");
  state = applyOp(state, { kind: "delete-reflection", id: id(9) });
  assert.deepEqual(state.reflections, []);
});

test("signed-in changes replay safely on top of whatever the server last sent", () => {
  // Device A recorded a moment and moved another while offline; device B deleted one.
  const server = withMoments(moment(1, "2026-12-01"), moment(2, "2026-12-02"));
  const outbox: JourneyOp[] = [
    { kind: "add-moment", moment: moment(3, "2026-12-03") },
    { kind: "move-moment", id: id(2), day: "2026-11-30" },
  ];
  const view = applyOps(server, outbox);
  assert.deepEqual(view.moments.map(m => [m.id, m.day]), [[id(1), "2026-12-01"], [id(2), "2026-11-30"], [id(3), "2026-12-03"]]);
  // After the server confirms the add, replaying the same outbox does not duplicate it.
  const confirmed = withMoments(...view.moments);
  assert.equal(applyOps(confirmed, outbox).moments.length, 3);
  // A moment deleted on another device stays deleted; moving it again is a no-op.
  const afterOtherDevice = withMoments(moment(1, "2026-12-01"));
  assert.deepEqual(applyOps(afterOtherDevice, [{ kind: "move-moment", id: id(2), day: "2026-11-29" }]).moments.map(m => m.id), [id(1)]);
  // Delete-all wipes the journal and resets the settings.
  const wiped = applyOp({ ...view, prefs: { trackingEnabled: false, hideStreaks: true } }, { kind: "delete-all" });
  assert.deepEqual(wiped, emptyJourney());
});

test("moving a guest journal into an account skips what the account already has", () => {
  const guest = withMoments(moment(1, "2026-12-01"), moment(2, "2026-12-02"));
  guest.prefs = { trackingEnabled: false, hideStreaks: true };
  const account = withMoments(moment(2, "2026-12-02"));
  const ops = migrationOps(account, guest);
  assert.deepEqual(ops.map(op => op.kind === "add-moment" && op.moment.id), [id(1)]);
  const merged = applyOps(account, ops);
  assert.equal(merged.moments.length, 2);
  assert.deepEqual(merged.prefs, account.prefs, "the account keeps its own settings");
  assert.deepEqual(migrationOps(merged, guest), [], "importing twice adds nothing");
});

test("stored data is read defensively and exported with an honest note", () => {
  assert.deepEqual(parseJourney(null), emptyJourney());
  assert.deepEqual(parseJourney("not json"), emptyJourney());
  const stored = parseJourney(JSON.stringify({
    moments: [moment(1, "2026-12-01"), moment(1, "2026-12-01"), { id: "x", day: "2026-12-01" },
      moment(2, "2026-13-01"), { ...moment(3, "2026-12-02"), timeZone: "Mars/Olympus" }],
    reflections: [{ id: id(5), body: "", day: null, createdAt: "", updatedAt: "" }],
    prefs: { trackingEnabled: false },
  }));
  assert.deepEqual(stored.moments.map(m => m.id), [id(1)]);
  assert.deepEqual(stored.reflections, []);
  assert.deepEqual(stored.prefs, { trackingEnabled: false, hideStreaks: false });
  assert.deepEqual(parseOutbox(JSON.stringify([{ kind: "delete-all" }, { kind: "hack" }, { kind: "move-moment", id: id(1), day: "nope" }])), [{ kind: "delete-all" }]);
  const exported = JSON.parse(exportJourney(stored, new Date("2026-12-03T00:00:00Z")));
  assert.equal(exported.moments.length, 1);
  assert.match(exported.note, /not religious merit or acceptance/);
});
