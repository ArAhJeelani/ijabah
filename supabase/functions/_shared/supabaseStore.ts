// DispatchStore backed by Supabase, used inside the Edge Functions with the service-role
// client. The SQL it relies on (unique keys, claim_push_deliveries, push_recipients and
// the RLS rules) is exercised against PostgreSQL in server/push.test.mjs.
import type {
  AttemptRecord, ClaimedDelivery, DeliveryStatus, DispatchStore, PlannedDelivery, Recipient, Subscription,
} from "./dispatch.ts";

// The small part of supabase-js used here, described structurally so this file does not
// depend on how the library is imported.
type Result<T> = PromiseLike<{ data: T | null; error: { message: string; code?: string } | null }>;
// deno-lint-ignore no-explicit-any
type Query = any;
export interface ServiceClient {
  from(table: string): Query;
  rpc(fn: string, args?: Record<string, unknown>): Result<unknown>;
}

function check<T>(result: { data: unknown; error: { message: string; code?: string } | null }, action: string): T {
  if (result.error) throw new Error(`${action}: ${result.error.message}`);
  return result.data as T;
}

type DeliveryRow = { id: string; owner_id: string; schedule_id: string; occurrence_at: string; kind: "reminder" | "test"; attempts: number };
const claimed = (row: DeliveryRow): ClaimedDelivery => ({
  id: row.id, ownerId: row.owner_id, scheduleId: row.schedule_id, occurrenceAt: row.occurrence_at,
  kind: row.kind, attempts: row.attempts,
});

export function supabaseStore(client: ServiceClient): DispatchStore {
  return {
    async recipients(ownerIds) {
      const rows = check<Array<Record<string, unknown>>>(
        await client.rpc("push_recipients", { p_owner_ids: ownerIds ?? null }), "Load recipients") ?? [];
      return rows.map((row): Recipient => ({
        ownerId: row.owner_id as string,
        timeZone: row.time_zone as string,
        quietStart: (row.quiet_start as string | null) ?? null,
        quietEnd: (row.quiet_end as string | null) ?? null,
        showPreviews: row.show_previews === true,
        organizer: row.organizer ?? null,
      }));
    },

    async plan(rows: PlannedDelivery[]) {
      for (let i = 0; i < rows.length; i += 500) {
        const batch = rows.slice(i, i + 500).map(row => ({
          owner_id: row.ownerId, schedule_id: row.scheduleId, occurrence_at: row.occurrenceAt,
          status: row.status, last_error: row.lastError ?? null,
        }));
        // ON CONFLICT DO NOTHING: an occurrence that is already queued is left untouched.
        check(await client.from("push_deliveries").upsert(batch, {
          onConflict: "owner_id,schedule_id,occurrence_at", ignoreDuplicates: true,
        }), "Plan deliveries");
      }
    },

    async claim(limit, leaseSeconds, maxAttempts) {
      const rows = check<DeliveryRow[]>(await client.rpc("claim_push_deliveries", {
        p_limit: limit, p_lease_seconds: leaseSeconds, p_max_attempts: maxAttempts,
      }), "Claim deliveries") ?? [];
      return rows.map(claimed);
    },

    async createTestDelivery(ownerId, minute, leaseSeconds) {
      const result = await client.from("push_deliveries").insert({
        owner_id: ownerId, schedule_id: "test", occurrence_at: minute, kind: "test",
        status: "sending", attempts: 1, lease_until: new Date(Date.now() + leaseSeconds * 1000).toISOString(),
      }).select("id,owner_id,schedule_id,occurrence_at,kind,attempts").single();
      if (result.error?.code === "23505") return null; // already sent a test this minute
      return claimed(check<DeliveryRow>(result, "Create test delivery"));
    },

    async subscriptions(ownerId) {
      const rows = check<Array<Record<string, unknown>>>(await client.from("push_subscriptions")
        .select("id,endpoint,p256dh,auth,failure_count").eq("owner_id", ownerId), "Load devices") ?? [];
      return rows.map((row): Subscription => ({
        id: row.id as string, endpoint: row.endpoint as string, p256dh: row.p256dh as string,
        auth: row.auth as string, failureCount: row.failure_count as number,
      }));
    },

    async recordAttempt(attempt: AttemptRecord) {
      check(await client.from("push_delivery_attempts").insert({
        delivery_id: attempt.deliveryId, owner_id: attempt.ownerId, subscription_id: attempt.subscriptionId,
        outcome: attempt.outcome, http_status: attempt.httpStatus, detail: attempt.detail ?? null,
      }), "Record attempt");
    },

    async finish(id, attempts, update: { status: DeliveryStatus; nextAttemptAt?: string; lastError?: string }) {
      // Matching on status and attempts is a fencing check: if this run's lease expired
      // and another run took the delivery, this stale update changes nothing.
      const rows = check<Array<{ id: string }>>(await client.from("push_deliveries").update({
        status: update.status, last_error: update.lastError ?? null, lease_until: null,
        next_attempt_at: update.nextAttemptAt ?? new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq("id", id).eq("status", "sending").eq("attempts", attempts).select("id"), "Finish delivery") ?? [];
      return rows.length === 1;
    },

    async subscriptionSucceeded(id) {
      check(await client.from("push_subscriptions")
        .update({ failure_count: 0, last_success_at: new Date().toISOString() }).eq("id", id), "Update device");
    },

    async subscriptionRejected(id) {
      const row = check<{ failure_count: number } | null>(await client.from("push_subscriptions")
        .select("failure_count").eq("id", id).maybeSingle(), "Read device");
      if (!row) return 0;
      const failures = row.failure_count + 1;
      check(await client.from("push_subscriptions").update({ failure_count: failures }).eq("id", id), "Update device");
      return failures;
    },

    async removeSubscription(id) {
      check(await client.from("push_subscriptions").delete().eq("id", id), "Remove device");
    },
  };
}
