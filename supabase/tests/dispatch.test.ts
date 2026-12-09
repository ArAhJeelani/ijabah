// The reminder pipeline end to end, with a mocked push provider and an in-memory store
// that follows the same rules as the SQL (unique occurrence key, leases, attempt cap,
// fencing). server/push.test.mjs checks the SQL itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dispatch, sendTest, settings, type AttemptRecord, type ClaimedDelivery, type DeliveryStatus,
  type DispatchStore, type PlannedDelivery, type Recipient, type Subscription,
} from "../functions/_shared/dispatch.ts";
import type { PushResponse, PushSender, PushTarget, SendOptions } from "../functions/_shared/webpush.ts";

const zone = "America/Toronto";
const alice = "alice", bob = "bob";
const minute = 60_000;
// 21:00 in Toronto on 2026-12-03 (EST, UTC-5).
const nine = Date.parse("2026-12-04T02:00:00Z");

type Row = {
  id: string; ownerId: string; scheduleId: string; occurrenceAt: string; kind: "reminder" | "test";
  status: DeliveryStatus; attempts: number; nextAttemptAt: number; leaseUntil: number | null; lastError?: string;
};

class MemoryStore implements DispatchStore {
  rows: Row[] = [];
  attempts: AttemptRecord[] = [];
  devices: Array<Subscription & { ownerId: string }> = [];
  people = new Map<string, Omit<Recipient, "ownerId">>();
  loseLeases = false;
  clock: () => number;
  constructor(clock: () => number) { this.clock = clock; }

  async recipients(ownerIds?: string[]) {
    return [...this.people].filter(([id]) => this.devices.some(d => d.ownerId === id) && (!ownerIds || ownerIds.includes(id)))
      .map(([ownerId, rest]) => structuredClone({ ownerId, ...rest }));
  }
  async plan(rows: PlannedDelivery[]) {
    for (const row of rows) {
      if (this.rows.some(r => r.ownerId === row.ownerId && r.scheduleId === row.scheduleId && r.occurrenceAt === row.occurrenceAt)) continue;
      this.rows.push({ id: crypto.randomUUID(), kind: "reminder", attempts: 0, nextAttemptAt: this.clock(), leaseUntil: null, ...row });
    }
  }
  async claim(limit: number, leaseSeconds: number, maxAttempts: number) {
    const now = this.clock();
    const due = (r: Row) => (r.status === "pending" && r.nextAttemptAt <= now) || (r.status === "sending" && r.leaseUntil! < now);
    for (const r of this.rows) if (due(r) && r.attempts >= maxAttempts) Object.assign(r, { status: "failed", lastError: "Retry limit reached.", leaseUntil: null });
    return this.rows.filter(due).slice(0, limit).map(r => {
      Object.assign(r, { status: "sending", attempts: r.attempts + 1, leaseUntil: now + leaseSeconds * 1000 });
      return this.claimed(r);
    });
  }
  claimed(r: Row): ClaimedDelivery {
    return { id: r.id, ownerId: r.ownerId, scheduleId: r.scheduleId, occurrenceAt: r.occurrenceAt, kind: r.kind, attempts: r.attempts };
  }
  async createTestDelivery(ownerId: string, minuteIso: string, leaseSeconds: number) {
    if (this.rows.some(r => r.ownerId === ownerId && r.scheduleId === "test" && r.occurrenceAt === minuteIso)) return null;
    const row: Row = { id: crypto.randomUUID(), ownerId, scheduleId: "test", occurrenceAt: minuteIso, kind: "test",
      status: "sending", attempts: 1, nextAttemptAt: this.clock(), leaseUntil: this.clock() + leaseSeconds * 1000 };
    this.rows.push(row);
    return this.claimed(row);
  }
  async subscriptions(ownerId: string) { return this.devices.filter(d => d.ownerId === ownerId).map(d => ({ ...d })); }
  async recordAttempt(attempt: AttemptRecord) { this.attempts.push(attempt); }
  async finish(id: string, attempts: number, update: { status: DeliveryStatus; nextAttemptAt?: string; lastError?: string }) {
    const row = this.rows.find(r => r.id === id && r.status === "sending" && r.attempts === attempts);
    if (!row || this.loseLeases) return false;
    Object.assign(row, { status: update.status, lastError: update.lastError, leaseUntil: null,
      nextAttemptAt: update.nextAttemptAt ? Date.parse(update.nextAttemptAt) : this.clock() });
    return true;
  }
  async subscriptionSucceeded(id: string) { const d = this.devices.find(x => x.id === id); if (d) d.failureCount = 0; }
  async subscriptionRejected(id: string) { const d = this.devices.find(x => x.id === id); return d ? ++d.failureCount : 0; }
  async removeSubscription(id: string) { this.devices = this.devices.filter(d => d.id !== id); }
  status(scheduleId: string) { return this.rows.filter(r => r.scheduleId === scheduleId).map(r => r.status); }
}

/** A push provider double: answers from a script per endpoint and records every send. */
class MockPush implements PushSender {
  sent: Array<{ endpoint: string; payload: Record<string, string>; options: SendOptions }> = [];
  answer: (endpoint: string, call: number) => PushResponse | Error;
  constructor(answer: (endpoint: string, call: number) => PushResponse | Error = () => ({ status: 201 })) { this.answer = answer; }
  async send(target: PushTarget, payload: string, options: SendOptions) {
    await new Promise(resolve => setImmediate(resolve)); // let overlapping runs interleave
    const reply = this.answer(target.endpoint, this.sent.filter(s => s.endpoint === target.endpoint).length);
    this.sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload), options });
    if (reply instanceof Error) throw reply;
    return reply;
  }
}

function organizer(overrides: Record<string, unknown> = {}) {
  return {
    version: 2,
    ids: ["knowledge", "from-a-newer-version"],
    personal: [{ id: "private", title: "For my family", personal: true }],
    collections: [],
    schedules: [{
      id: "night", target: { kind: "dua", id: "private" }, date: "2026-12-01", time: "21:00",
      recurrence: { frequency: "daily", weekdays: [] }, note: "", paused: false, createdAt: "2026-12-01",
    }],
    ...overrides,
  };
}

function setup(now = nine, devices = 1) {
  const clock = { now };
  const store = new MemoryStore(() => clock.now);
  store.people.set(alice, { timeZone: zone, quietStart: null, quietEnd: null, showPreviews: false, organizer: organizer() });
  for (let i = 1; i <= devices; i++) {
    store.devices.push({ id: `a${i}`, ownerId: alice, endpoint: `https://fcm.googleapis.com/fcm/send/a${i}`, p256dh: "k", auth: "s", failureCount: 0 });
  }
  return { clock, store };
}

test("overlapping routine reminders share one delivery, use the routine zone and open a private generic route", async () => {
  const { clock, store } = setup(nine);
  const recipient = store.people.get(alice)!;
  const reminder = { id: "overlap1", target: {kind:"routine", id:"morning"}, date:"2026-12-01", time:"02:00",
    recurrence:{frequency:"daily", weekdays:[]}, note:"private note", paused:false };
  recipient.showPreviews = true;
  recipient.organizer = organizer({ schedules:[], routineState: {
    routines:[{id:"morning", name:"Private routine", timeZone:"UTC", paused:false}],
    schedules:[reminder,{...reminder,id:"overlap2"}],
  } });
  const push = new MockPush();
  await dispatch(store, push, clock.now);
  assert.equal(push.sent.length,1);
  assert.equal(push.sent[0].payload.url,"/routines/morning");
  assert.equal(push.sent[0].payload.body,"A moment set aside for your du’a.");
  assert.deepEqual(store.status("routine:morning"),["accepted"]);
});

test("a due reminder is sent once per device, even when runs repeat or overlap", async () => {
  const { clock, store } = setup(nine, 2);
  const push = new MockPush();
  await Promise.all([dispatch(store, push, clock.now), dispatch(store, push, clock.now)]);
  clock.now += 30_000;
  await dispatch(store, push, clock.now);
  assert.deepEqual(push.sent.map(s => s.endpoint).sort(), [
    "https://fcm.googleapis.com/fcm/send/a1", "https://fcm.googleapis.com/fcm/send/a2"]);
  assert.deepEqual(store.status("night"), ["accepted"]);
  // The next day's reminder is a different occurrence and is sent normally.
  clock.now = nine + 24 * 3600_000;
  await dispatch(store, push, clock.now);
  assert.equal(push.sent.length, 4);
});

test("the notification is generic by default, opens the right page, and is tagged to collapse duplicates", async () => {
  const { clock, store } = setup();
  const push = new MockPush();
  await dispatch(store, push, clock.now);
  const [{ payload, options }] = push.sent;
  const id = store.rows[0].id;
  assert.deepEqual(payload, { v: 1, title: "Ijabah", body: "A moment set aside for your du’a.",
    url: "/calendar?date=2026-12-03", tag: `ijabah-${id}` });
  assert.equal(options.topic, id.replace(/-/g, ""));
  assert.equal(options.ttlSeconds, settings.ttlSeconds);

  store.people.get(alice)!.showPreviews = true;
  clock.now += 24 * 3600_000;
  await dispatch(store, push, clock.now);
  assert.equal(push.sent[1].payload.body, "For my family");
});

test("paused, deleted, moved or quiet-hour reminders are not sent", async () => {
  const late = (changes: Record<string, unknown>) => organizer({ schedules: [{ ...organizer().schedules[0], ...changes }] });
  for (const [label, data] of [
    ["paused", late({ paused: true })],
    ["deleted", organizer({ schedules: [] })],
    ["moved", late({ time: "22:00" })],
  ] as const) {
    const { clock, store } = setup();
    const push = new MockPush();
    // Planned at 21:00, then the schedule changes before the send is processed.
    await store.plan([{ ownerId: alice, scheduleId: "night", occurrenceAt: new Date(nine).toISOString(), status: "pending" }]);
    store.people.get(alice)!.organizer = data;
    await dispatch(store, push, clock.now);
    assert.equal(push.sent.length, 0, label);
    assert.deepEqual(store.status("night"), ["cancelled"], label);
  }

  const { clock, store } = setup();
  Object.assign(store.people.get(alice)!, { quietStart: "20:30:00", quietEnd: "06:00:00" });
  const push = new MockPush();
  await dispatch(store, push, clock.now);
  assert.equal(push.sent.length, 0);
  assert.deepEqual(store.status("night"), ["suppressed"]);
});

test("turning notifications off (no devices) stops future sends; unknown du’a IDs do not block reminders", async () => {
  const { clock, store } = setup();
  const push = new MockPush();
  store.devices = [];
  await dispatch(store, push, clock.now);
  assert.equal(push.sent.length, 0);
  assert.equal(store.rows.length, 0);

  const second = setup();
  second.store.people.get(alice)!.organizer = organizer({
    schedules: [{ ...organizer().schedules[0], target: { kind: "dua", id: "from-a-newer-version" } }],
  });
  await dispatch(second.store, push, second.clock.now);
  assert.equal(push.sent.length, 1);
});

test("an expired device is removed while another device still receives the reminder", async () => {
  const { clock, store } = setup(nine, 2);
  const push = new MockPush(endpoint => ({ status: endpoint.endsWith("a1") ? 410 : 201 }));
  await dispatch(store, push, clock.now);
  assert.deepEqual(store.status("night"), ["accepted"]);
  assert.deepEqual(store.devices.map(d => d.id), ["a2"]);
  assert.deepEqual(store.attempts.map(a => [a.subscriptionId, a.outcome, a.httpStatus]).sort(),
    [["a1", "expired", 410], ["a2", "accepted", 201]]);
});

test("temporary failures retry with backoff, never re-send to a device that accepted, and stop at the limit", async () => {
  // First attempt: the push service is down for every device.
  const { clock, store } = setup(nine, 2);
  let outage = true;
  const push = new MockPush(() => (outage ? { status: 503 } : { status: 201 }));
  await dispatch(store, push, clock.now);
  assert.deepEqual(store.status("night"), ["pending"]);
  assert.equal(store.rows[0].nextAttemptAt, nine + minute);

  await dispatch(store, push, clock.now + 30_000); // before the retry time: nothing happens
  assert.equal(push.sent.length, 2);
  outage = false;
  clock.now += minute;
  await dispatch(store, push, clock.now);
  assert.deepEqual(store.status("night"), ["accepted"]);
  assert.equal(push.sent.length, 4);

  // A permanent outage gives up after maxAttempts, sending at most that many times per device.
  const down = setup();
  const failing = new MockPush(() => ({ status: 500 }));
  for (let i = 0; i < 12; i++) {
    await dispatch(down.store, failing, down.clock.now);
    down.clock.now += 16 * minute;
  }
  assert.deepEqual(down.store.status("night").slice(0, 1), ["failed"]);
  assert.equal(failing.sent.filter(s => s.payload.tag.endsWith(down.store.rows[0].id)).length, settings.maxAttempts);
});

test("a device that keeps rejecting requests is removed; a crash mid-send is retried after the lease", async () => {
  const { clock, store } = setup();
  const push = new MockPush(() => ({ status: 403 }));
  for (let day = 0; day < settings.rejectLimit; day++) {
    await dispatch(store, push, clock.now + day * 24 * 3600_000);
  }
  assert.deepEqual(store.devices, []);

  const crash = setup();
  let calls = 0;
  const flaky = new MockPush(() => (calls++ === 0 ? new Error("worker crashed") : { status: 201 }));
  await dispatch(crash.store, flaky, crash.clock.now);
  assert.deepEqual(crash.store.status("night"), ["sending"]); // leased, not lost
  await dispatch(crash.store, flaky, crash.clock.now + 30_000);
  assert.equal(flaky.sent.length, 1, "still leased: not taken by another run");
  crash.clock.now += (settings.leaseSeconds + 1) * 1000;
  await dispatch(crash.store, flaky, crash.clock.now);
  assert.deepEqual(crash.store.status("night"), ["accepted"]);
});

test("missed runs catch up briefly, but stale reminders are never sent", async () => {
  const { clock, store } = setup(nine + 10 * minute); // Cron was down for ten minutes
  const push = new MockPush();
  await dispatch(store, push, clock.now);
  assert.equal(push.sent.length, 1);

  const stale = setup(nine + 20 * minute); // beyond the 15-minute catch-up window
  await dispatch(stale.store, push, stale.clock.now);
  assert.equal(stale.store.rows.length, 0);

  // A queued reminder whose retries run past two hours is marked failed instead of sent.
  const old = setup(nine + 3 * 3600_000);
  await old.store.plan([{ ownerId: alice, scheduleId: "night", occurrenceAt: new Date(nine).toISOString(), status: "pending" }]);
  await dispatch(old.store, push, old.clock.now);
  assert.deepEqual(old.store.status("night"), ["failed"]);
  assert.equal(push.sent.length, 1);
});

test("a lost lease is reported, not double-finished", async () => {
  const { clock, store } = setup();
  store.loseLeases = true;
  const warnings: string[] = [];
  await dispatch(store, new MockPush(), clock.now, { info() {}, warn: message => warnings.push(message) });
  assert.deepEqual(warnings, ["Delivery lease was lost before it finished"]);
});

test("test notifications go only to the caller's own devices, at most once a minute", async () => {
  const { clock, store } = setup();
  store.people.set(bob, { timeZone: "UTC", quietStart: null, quietEnd: null, showPreviews: false, organizer: null });
  store.devices.push({ id: "b1", ownerId: bob, endpoint: "https://fcm.googleapis.com/fcm/send/b1", p256dh: "k", auth: "s", failureCount: 0 });
  const push = new MockPush();
  const result = await sendTest(store, push, alice, clock.now);
  assert.equal(result.status, "accepted");
  assert.deepEqual(push.sent.map(s => s.endpoint), ["https://fcm.googleapis.com/fcm/send/a1"]);
  assert.match(push.sent[0].payload.body, /test reminder/);
  assert.equal((await sendTest(store, push, alice, clock.now + 20_000)).status, "rate-limited");
  assert.equal((await sendTest(store, push, alice, clock.now + minute)).status, "accepted");

  const none = setup();
  none.store.devices = [];
  assert.equal((await sendTest(none.store, push, alice, none.clock.now)).status, "cancelled");
});
