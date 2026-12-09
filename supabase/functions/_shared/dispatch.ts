// The reminder pipeline. Supabase Cron calls the push-dispatch Edge Function once a
// minute, which runs dispatch() below:
//
//   1. PLAN    For every account with at least one subscribed device, read its schedules
//              and insert one push_deliveries row per occurrence that fell due in the last
//              few minutes. The table has a UNIQUE (owner, schedule, occurrence) key and
//              rows are inserted with ON CONFLICT DO NOTHING, so planning the same minute
//              twice (a retry, or two overlapping runs) creates nothing new.
//   2. CLAIM   Atomically take a batch of due rows (FOR UPDATE SKIP LOCKED in SQL). A
//              claimed row is leased for a couple of minutes, so an overlapping run skips
//              it instead of sending it again.
//   3. CHECK   Re-read the schedule. If it was deleted, paused or moved since planning,
//              cancel instead of sending.
//   4. SEND    Encrypt and send to each of the account's devices, logging each attempt.
//   5. RECORD  Mark the delivery accepted, retry later (temporary failure), or failed.
//
// Nothing here depends on the browser being open, and no setTimeout is involved: the
// schedule lives in the database and Cron provides the clock.
//
// This module talks to the database only through the DispatchStore interface. The Edge
// Functions pass a Supabase-backed store; the tests pass an in-memory one, and a mock
// PushSender instead of real push services.

import {
  classifyPushStatus, inQuietHours, isValidTimeZone, occurrencesBetween, readSchedules,
  reminderMessage, reminderUrl, retryDelayMs, testReminder, wallClock,
  type PushOutcome, type ReminderSchedule,
} from "./reminders.ts";
import type { PushSender } from "./webpush.ts";

export interface Recipient {
  ownerId: string;
  timeZone: string;
  quietStart: string | null;
  quietEnd: string | null;
  showPreviews: boolean;
  organizer: unknown; // the stored organizer document (read-only here)
}

export interface Subscription { id: string; endpoint: string; p256dh: string; auth: string; failureCount: number }

export type DeliveryStatus = "pending" | "sending" | "accepted" | "suppressed" | "cancelled" | "failed";

export interface PlannedDelivery {
  ownerId: string;
  scheduleId: string;
  occurrenceAt: string; // ISO timestamp
  status: "pending" | "suppressed";
  lastError?: string;
}

export interface ClaimedDelivery {
  id: string;
  ownerId: string;
  scheduleId: string;
  occurrenceAt: string;
  kind: "reminder" | "test";
  attempts: number; // includes this attempt; also used as a fencing token when finishing
}

export interface AttemptRecord {
  deliveryId: string;
  ownerId: string;
  subscriptionId: string;
  outcome: PushOutcome;
  httpStatus: number;
  detail?: string;
}

export interface DispatchStore {
  /** Accounts that have at least one subscribed device (optionally only these owners). */
  recipients(ownerIds?: string[]): Promise<Recipient[]>;
  /** Insert rows, ignoring any that already exist for the same owner, schedule and occurrence. */
  plan(rows: PlannedDelivery[]): Promise<void>;
  /** Lease up to `limit` due deliveries; deliveries out of attempts become failed instead. */
  claim(limit: number, leaseSeconds: number, maxAttempts: number): Promise<ClaimedDelivery[]>;
  /** Create and lease a test delivery for this minute, or return null if one already exists. */
  createTestDelivery(ownerId: string, minute: string, leaseSeconds: number): Promise<ClaimedDelivery | null>;
  subscriptions(ownerId: string): Promise<Subscription[]>;
  recordAttempt(attempt: AttemptRecord): Promise<void>;
  /** Update only if the row is still ours (status sending, same attempts). Returns whether it was. */
  finish(id: string, attempts: number, update: { status: DeliveryStatus; nextAttemptAt?: string; lastError?: string }): Promise<boolean>;
  subscriptionSucceeded(id: string): Promise<void>;
  /** Count a permanent rejection; returns the new consecutive failure count. */
  subscriptionRejected(id: string): Promise<number>;
  removeSubscription(id: string): Promise<void>;
}

export const settings = {
  lookbackMs: 15 * 60_000, // after an outage, catch up on the last 15 minutes only
  maxLatenessMs: 2 * 3600_000, // never send a reminder more than 2 hours late
  maxAttempts: 5,
  leaseSeconds: 120,
  claimLimit: 100,
  ttlSeconds: 3600, // a push service may hold a message for an offline device up to an hour
  rejectLimit: 3, // remove a device after 3 consecutive permanent rejections
};

export interface Logger { info(message: string, data?: unknown): void; warn(message: string, data?: unknown): void }
const silent: Logger = { info() {}, warn() {} };

const iso = (ms: number) => new Date(ms).toISOString();
const deliveryKey = (schedule: ReminderSchedule) => schedule.target.kind === 'routine' ? `routine:${schedule.target.id}` : schedule.id;

// ---------------------------------------------------------------------------------------
// 1. Plan

export function planFor(recipient: Recipient, now: number, lookbackMs = settings.lookbackMs): PlannedDelivery[] {
  if (!isValidTimeZone(recipient.timeZone)) return [];
  const rows: PlannedDelivery[] = [];
  const planned = new Set<string>();
  for (const schedule of readSchedules(recipient.organizer)) {
    for (const occurrence of occurrencesBetween(schedule, schedule.timeZone ?? recipient.timeZone, now - lookbackMs, now)) {
      const scheduleId = deliveryKey(schedule);
      const key = JSON.stringify([scheduleId, occurrence.at]);
      if (planned.has(key)) continue;
      planned.add(key);
      const quiet = inQuietHours(occurrence.at, recipient.timeZone, recipient.quietStart, recipient.quietEnd);
      rows.push({
        ownerId: recipient.ownerId, scheduleId, occurrenceAt: iso(occurrence.at),
        status: quiet ? "suppressed" : "pending",
        lastError: quiet ? "Skipped during quiet hours." : undefined,
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------
// 3–5. Check, send, record

export interface DeliveryResult {
  status: DeliveryStatus;
  devices: { accepted: number; retry: number; rejected: number; expired: number };
  reason?: string;
}

function stillDue(schedule: ReminderSchedule | undefined, recipient: Recipient, occurrenceAt: number) {
  if (!schedule || schedule.paused || !isValidTimeZone(recipient.timeZone)) return false;
  // Recompute from the CURRENT schedule: if the time, date or repeat rule was edited after
  // planning, this occurrence no longer exists and must not be sent.
  return occurrencesBetween(schedule, schedule.timeZone ?? recipient.timeZone, occurrenceAt - 1, occurrenceAt).length === 1;
}

export async function deliver(
  store: DispatchStore, sender: PushSender, delivery: ClaimedDelivery,
  recipient: Recipient | undefined, now: number, log: Logger = silent,
): Promise<DeliveryResult> {
  const devices = { accepted: 0, retry: 0, rejected: 0, expired: 0 };
  const finish = async (status: DeliveryStatus, reason?: string, nextAttemptAt?: string): Promise<DeliveryResult> => {
    const ours = await store.finish(delivery.id, delivery.attempts, { status, lastError: reason, nextAttemptAt });
    if (!ours) log.warn("Delivery lease was lost before it finished", { delivery: delivery.id });
    return { status, devices, reason };
  };

  const occurrenceAt = Date.parse(delivery.occurrenceAt);
  let message = testReminder;
  let url = "/calendar";
  if (delivery.kind === "reminder") {
    if (!recipient) return finish("cancelled", "Reminders are no longer enabled for this account.");
    const schedule = readSchedules(recipient.organizer).find(item => deliveryKey(item) === delivery.scheduleId && stillDue(item, recipient, occurrenceAt));
    if (!schedule) return finish("cancelled", "The schedule was removed, paused or changed.");
    if (now - occurrenceAt > settings.maxLatenessMs) return finish("failed", "Too late to send.");
    message = reminderMessage(schedule, recipient.organizer, recipient.showPreviews);
    url = schedule.target.kind === 'routine' ? `/routines/${encodeURIComponent(schedule.target.id)}` : reminderUrl(wallClock(occurrenceAt, recipient.timeZone).day);
  }

  const subscriptions = await store.subscriptions(delivery.ownerId);
  if (!subscriptions.length) return finish("cancelled", "No subscribed devices.");

  // The tag makes a device replace, rather than stack, two copies of the same reminder.
  const payload = JSON.stringify({ v: 1, title: message.title, body: message.body, url, tag: `ijabah-${delivery.id}` });
  let retryAfter = 0;
  for (const subscription of subscriptions) {
    const response = await sender.send(subscription, payload, {
      ttlSeconds: delivery.kind === "test" ? 300 : settings.ttlSeconds,
      topic: delivery.id.replace(/-/g, ""),
      urgency: "normal",
    });
    const outcome = classifyPushStatus(response.status);
    devices[outcome]++;
    await store.recordAttempt({
      deliveryId: delivery.id, ownerId: delivery.ownerId, subscriptionId: subscription.id,
      outcome, httpStatus: response.status, detail: response.detail?.slice(0, 300),
    });
    if (outcome === "accepted") {
      await store.subscriptionSucceeded(subscription.id);
    } else if (outcome === "expired") {
      // The browser unsubscribed or the subscription expired. It can never work again.
      await store.removeSubscription(subscription.id);
    } else if (outcome === "rejected") {
      const failures = await store.subscriptionRejected(subscription.id);
      if (failures >= settings.rejectLimit) await store.removeSubscription(subscription.id);
    } else {
      retryAfter = Math.max(retryAfter, response.retryAfterSeconds ?? 0);
    }
  }

  // If ANY device accepted, the reminder is done: retrying would duplicate it on the
  // devices that already have it. Only when nothing was accepted is a retry considered.
  if (devices.accepted) return finish("accepted");
  if (devices.retry && delivery.attempts < settings.maxAttempts && delivery.kind === "reminder") {
    return finish("pending", "Push service temporarily unavailable.", iso(now + retryDelayMs(delivery.attempts, retryAfter)));
  }
  return finish("failed", devices.retry ? "Retry limit reached." : "No device accepted the reminder.");
}

// ---------------------------------------------------------------------------------------
// The whole run

export interface DispatchSummary {
  planned: number;
  suppressed: number;
  claimed: number;
  results: Record<DeliveryStatus, number>;
}

export async function dispatch(store: DispatchStore, sender: PushSender, now: number, log: Logger = silent): Promise<DispatchSummary> {
  const recipients = await store.recipients();
  const byOwner = new Map(recipients.map(recipient => [recipient.ownerId, recipient]));

  const planned: PlannedDelivery[] = [];
  for (const recipient of recipients) {
    try {
      planned.push(...planFor(recipient, now));
    } catch (error) {
      // One account's unusual data must never stop everyone else's reminders.
      log.warn("Could not plan reminders for an account", { owner: recipient.ownerId, error: String(error) });
    }
  }
  if (planned.length) await store.plan(planned);

  const claimed = await store.claim(settings.claimLimit, settings.leaseSeconds, settings.maxAttempts);
  const results: Record<DeliveryStatus, number> = { pending: 0, sending: 0, accepted: 0, suppressed: 0, cancelled: 0, failed: 0 };
  for (const delivery of claimed) {
    try {
      const result = await deliver(store, sender, delivery, byOwner.get(delivery.ownerId), now, log);
      results[result.status]++;
    } catch (error) {
      // The lease expires and a later run retries it (attempts are capped).
      log.warn("Delivery failed unexpectedly", { delivery: delivery.id, error: String(error) });
    }
  }
  const summary = { planned: planned.length, suppressed: planned.filter(row => row.status === "suppressed").length, claimed: claimed.length, results };
  log.info("Dispatch finished", summary);
  return summary;
}

// ---------------------------------------------------------------------------------------
// Test notifications: only ever sent to the signed-in caller's own devices.

export async function sendTest(store: DispatchStore, sender: PushSender, ownerId: string, now: number) {
  // One test per minute per account: the minute is part of the delivery's unique key.
  const minute = iso(Math.floor(now / 60_000) * 60_000);
  const delivery = await store.createTestDelivery(ownerId, minute, settings.leaseSeconds);
  if (!delivery) return { status: "rate-limited" as const };
  return deliver(store, sender, delivery, undefined, now);
}
