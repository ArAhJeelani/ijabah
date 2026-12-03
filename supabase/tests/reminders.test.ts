import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScheduledDua } from "../../src/data/organizer.ts";
import { occursOn } from "../../src/utils/schedules.ts";
import {
  addDays, classifyPushStatus, genericReminder, inQuietHours, isValidTimeZone, localTimeToInstant,
  occurrencesBetween, occursOnDay, readSchedules, reminderMessage, reminderUrl, retryDelayMs, wallClock,
  type ReminderSchedule,
} from "../functions/_shared/reminders.ts";

const schedule = (overrides: Partial<ReminderSchedule> = {}): ReminderSchedule => ({
  id: "s", date: "2026-01-01", time: "21:00", frequency: "daily", weekdays: [], paused: false, note: "",
  target: { kind: "dua", id: "knowledge" }, ...overrides,
});
const at = (text: string) => Date.parse(text);

test("server recurrence rules match the calendar the app shows, for every frequency", () => {
  const cases: Array<Pick<ReminderSchedule, "date" | "frequency" | "weekdays" | "paused">> = [
    { date: "2026-01-31", frequency: "monthly", weekdays: [], paused: false }, // skips short months
    { date: "2028-02-29", frequency: "monthly", weekdays: [], paused: false }, // leap day
    { date: "2026-03-06", frequency: "weekly", weekdays: [], paused: false },
    { date: "2026-03-01", frequency: "weekdays", weekdays: [1, 3, 5], paused: false },
    { date: "2026-03-07", frequency: "daily", weekdays: [], paused: false },
    { date: "2026-03-08", frequency: "once", weekdays: [], paused: false },
    { date: "2026-03-08", frequency: "daily", weekdays: [], paused: true },
  ];
  for (const rule of cases) {
    const server = schedule(rule);
    const app: ScheduledDua = {
      id: "s", target: server.target as ScheduledDua["target"], date: rule.date, time: "21:00",
      recurrence: { frequency: rule.frequency, weekdays: rule.weekdays }, note: "", paused: rule.paused, createdAt: "",
    };
    for (let day = "2025-12-25"; day <= "2029-03-15"; day = addDays(day, 1)) {
      assert.equal(occursOnDay(server, day), occursOn(app, day), `${rule.frequency} from ${rule.date} on ${day}`);
    }
  }
});

test("wall-clock times become exact instants across daylight saving changes", () => {
  // Toronto: clocks go 02:00 -> 03:00 on 2026-03-08 and 02:00 -> 01:00 on 2026-11-01.
  const zone = "America/Toronto";
  assert.equal(localTimeToInstant("2026-03-07", "21:00", zone), at("2026-03-08T02:00:00Z")); // EST, UTC-5
  assert.equal(localTimeToInstant("2026-03-09", "21:00", zone), at("2026-03-10T01:00:00Z")); // EDT, UTC-4
  // 02:30 never happens on the spring-forward day: sent at 03:30 instead of being lost.
  assert.equal(localTimeToInstant("2026-03-08", "02:30", zone), at("2026-03-08T07:30:00Z"));
  assert.equal(wallClock(at("2026-03-08T07:30:00Z"), zone).time, "03:30");
  // 01:30 happens twice on the fall-back day: only the first one is used.
  assert.equal(localTimeToInstant("2026-11-01", "01:30", zone), at("2026-11-01T05:30:00Z"));
  // Other shapes of zone: no DST, a half-hour offset, and a southern-hemisphere half-hour DST jump.
  assert.equal(localTimeToInstant("2026-07-01", "05:00", "Asia/Kolkata"), at("2026-06-30T23:30:00Z"));
  assert.equal(localTimeToInstant("2026-03-29", "01:30", "Europe/London"), at("2026-03-29T01:30:00Z"));
  const lordHowe = localTimeToInstant("2026-10-04", "02:15", "Australia/Lord_Howe");
  assert.equal(wallClock(lordHowe, "Australia/Lord_Howe").time, "02:45");
});

test("a daily reminder fires exactly once per day through both DST transitions", () => {
  const zone = "America/Toronto";
  for (const [first, last] of [["2026-03-06", "2026-03-11"], ["2026-10-30", "2026-11-04"]]) {
    const daily = schedule({ time: "01:30" });
    const from = localTimeToInstant(first, "00:00", zone), to = localTimeToInstant(last, "00:00", zone);
    const found = [];
    // Step through the range in 15-minute windows, as the dispatcher does every minute.
    for (let t = from; t < to; t += 15 * 60_000) found.push(...occurrencesBetween(daily, zone, t, t + 15 * 60_000));
    const days = found.map(occurrence => occurrence.localDay);
    assert.deepEqual(days, [...new Set(days)], "no day fires twice");
    assert.equal(days.length, 5);
    for (const occurrence of found) assert.equal(wallClock(occurrence.at, zone).time, "01:30");
  }
});

test("occurrence windows include the current minute and exclude the previous run's", () => {
  const zone = "Europe/London";
  const weekly = schedule({ date: "2026-12-04", frequency: "weekly", time: "21:00" }); // Fridays
  const due = at("2026-12-11T21:00:00Z");
  assert.deepEqual(occurrencesBetween(weekly, zone, due - 60_000, due).map(o => o.localDay), ["2026-12-11"]);
  assert.deepEqual(occurrencesBetween(weekly, zone, due, due + 60_000), []);
  assert.deepEqual(occurrencesBetween(weekly, zone, due - 15 * 60_000, due - 1), []);
  assert.deepEqual(occurrencesBetween(schedule({ frequency: "once", date: "2026-12-11" }), zone, due - 1, due).length, 1);
  assert.deepEqual(occurrencesBetween(schedule({ paused: true }), zone, due - 1, due), []);
  assert.throws(() => occurrencesBetween(weekly, zone, due, due - 1));
});

test("quiet hours, including windows that cross midnight", () => {
  const zone = "America/Toronto";
  const local = (time: string) => localTimeToInstant("2026-12-02", time, zone);
  assert.equal(inQuietHours(local("23:00"), zone, "22:30:00", "06:00:00"), true);
  assert.equal(inQuietHours(local("05:59"), zone, "22:30", "06:00"), true);
  assert.equal(inQuietHours(local("06:00"), zone, "22:30", "06:00"), false);
  assert.equal(inQuietHours(local("12:00"), zone, "13:00", "15:00"), false);
  assert.equal(inQuietHours(local("14:00"), zone, "13:00", "15:00"), true);
  assert.equal(inQuietHours(local("14:00"), zone, null, null), false);
  assert.equal(isValidTimeZone("America/Toronto"), true);
  for (const bad of ["Mars/Olympus", "", 5, "x".repeat(65)]) assert.equal(isValidTimeZone(bad), false);
});

test("schedules are read defensively from the organizer and unknown du’a IDs are kept", () => {
  const good = { id: "a", target: { kind: "dua", id: "from-a-newer-version" }, date: "2026-12-01", time: "21:00",
    recurrence: { frequency: "daily", weekdays: [] }, note: "", paused: false };
  const schedules = readSchedules({ schedules: [
    good, good, // duplicate id
    { ...good, id: "b", time: "25:00" },
    { ...good, id: "c", recurrence: { frequency: "hourly", weekdays: [] } },
    { ...good, id: "d", date: "2026-02-30" },
    { ...good, id: "e", paused: "no" },
    null, "text",
    { ...good, id: "f", target: { kind: "collection", id: "night" }, recurrence: { frequency: "weekdays", weekdays: [5] } },
  ] });
  assert.deepEqual(schedules.map(s => [s.id, s.target.id]), [["a", "from-a-newer-version"], ["f", "night"]]);
  assert.deepEqual(readSchedules(null), []);
  assert.deepEqual(readSchedules({ schedules: "nope" }), []);
});

test("lock-screen text is generic unless previews are on, and never carries raw control characters", () => {
  const organizer = {
    personal: [{ id: "p", title: "For my mother’s\nhealth", personal: true }],
    collections: [{ id: "night", name: "Night prayers" }],
  };
  const personal = schedule({ target: { kind: "dua", id: "p" }, note: "Before Fajr" });
  assert.deepEqual(reminderMessage(personal, organizer, false), genericReminder);
  assert.deepEqual(reminderMessage(personal, organizer, true),
    { title: "Ijabah · Du’a reminder", body: "For my mother’s health · Before Fajr" });
  assert.equal(reminderMessage(schedule({ target: { kind: "collection", id: "night" } }), organizer, true).body, "Night prayers");
  // A catalog du'a's text is not on the server, so it falls back to the generic line.
  assert.equal(reminderMessage(schedule(), organizer, true).body, genericReminder.body);
  assert.ok(reminderMessage(schedule({ note: "x".repeat(500) }), organizer, true).body.length <= 120);
  assert.equal(reminderUrl("2026-12-03"), "/calendar?date=2026-12-03");
  assert.equal(reminderUrl("//evil.example"), "/calendar");
});

test("push service answers are classified without claiming delivery, with bounded backoff", () => {
  assert.equal(classifyPushStatus(201), "accepted");
  for (const status of [404, 410]) assert.equal(classifyPushStatus(status), "expired");
  for (const status of [0, 408, 429, 500, 503]) assert.equal(classifyPushStatus(status), "retry");
  for (const status of [400, 401, 403, 413]) assert.equal(classifyPushStatus(status), "rejected");
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(n => retryDelayMs(n) / 60_000), [1, 2, 4, 8, 15, 15]);
  assert.equal(retryDelayMs(1, 300), 300_000);
  assert.equal(retryDelayMs(1, 999_999), 3_600_000);
});
