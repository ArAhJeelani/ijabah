// Database security and queue behaviour for push reminders, against real PostgreSQL
// (embedded PGlite) with simulated Supabase roles. No Supabase project is needed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const alice = "10000000-0000-4000-8000-000000000001";
const bob = "10000000-0000-4000-8000-000000000002";
const aliceDevice = "30000000-0000-4000-8000-000000000001";
const bobDevice = "30000000-0000-4000-8000-000000000002";
const key = "B" + "x".repeat(86); // shape of a base64url P-256 public key
const secret = "y".repeat(22);
const fcm = (n) => `https://fcm.googleapis.com/fcm/send/device-${n}`;

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, service_role;
    insert into auth.users values ('${alice}'), ('${bob}');
  `);
  for (const name of ["20261124000100_organizers.sql", "20261202000100_push_reminders.sql"]) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8"));
  }
  return db;
}

const as = async (db, role, id = "") => {
  await db.exec(`reset role; set role ${role}`);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
};
const register = (db, device, endpoint) => db.query(
  "select public.register_push_subscription($1, $2, $3, $4, 'test agent') as id", [device, endpoint, key, secret]);

test("devices and settings are private to their owner and only registered through the safe function", async () => {
  const db = await database();
  try {
    await as(db, "authenticated", alice);
    await register(db, aliceDevice, fcm(1));
    // Re-enabling on the same device replaces the row (no duplicate notifications).
    await register(db, aliceDevice, fcm(2));
    assert.deepEqual((await db.query("select endpoint from push_subscriptions")).rows, [{ endpoint: fcm(2) }]);
    // Browsers cannot insert or rewrite subscriptions directly, or read the encryption keys.
    await assert.rejects(() => db.query(
      "insert into push_subscriptions (device_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)",
      [bobDevice, fcm(3), key, secret]), { code: "42501" });
    await assert.rejects(() => db.query("update push_subscriptions set owner_id = $1", [bob]), { code: "42501" });
    await assert.rejects(() => db.query("select p256dh from push_subscriptions"), { code: "42501" });
    // Only known push services are accepted, so the server never posts to arbitrary hosts.
    for (const endpoint of ["https://evil.example/push", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x"]) {
      await assert.rejects(() => register(db, aliceDevice, endpoint), { code: "23514" });
    }
    await register(db, aliceDevice, "https://web.push.apple.com/QAbc");
    await db.query("insert into push_preferences (time_zone, quiet_start, quiet_end) values ('America/Toronto', '22:30', '06:00')");
    await assert.rejects(() => db.query("update push_preferences set time_zone = 'Mars/Olympus'"), { code: "22023" });
    await assert.rejects(() => db.query("update push_preferences set quiet_end = null"), { code: "23514" });
    await assert.rejects(() => db.query("update push_preferences set owner_id = $1", [bob]), { code: "42501" });
    // The statement supabase-js sends for savePreferences (upsert without owner_id).
    await db.query(`insert into push_preferences (time_zone, quiet_start, quiet_end, show_previews) values ('Europe/London', null, null, true)
      on conflict (owner_id) do update set time_zone = excluded.time_zone, quiet_start = excluded.quiet_start,
      quiet_end = excluded.quiet_end, show_previews = excluded.show_previews`);
    assert.deepEqual((await db.query("select time_zone, quiet_start, show_previews from push_preferences")).rows,
      [{ time_zone: "Europe/London", quiet_start: null, show_previews: true }]);

    await as(db, "authenticated", bob);
    assert.deepEqual((await db.query("select id from push_subscriptions")).rows, []);
    assert.deepEqual((await db.query("select owner_id from push_preferences")).rows, []);
    await assert.rejects(() => db.query("insert into push_preferences (owner_id, time_zone) values ($1, 'UTC')", [alice]), { code: "42501" });
    assert.equal((await db.query("delete from push_subscriptions")).affectedRows, 0);
    // A shared computer: Bob signs in on the browser Alice left subscribed. The browser
    // endpoint moves to Bob, so Alice's reminders stop appearing on it.
    await register(db, bobDevice, "https://web.push.apple.com/QAbc");

    await as(db, "anon");
    await assert.rejects(() => db.query("select id from push_subscriptions"), { code: "42501" });
    await assert.rejects(() => register(db, aliceDevice, fcm(9)), { code: "42501" });

    await as(db, "service_role");
    assert.deepEqual((await db.query("select owner_id, endpoint from push_subscriptions order by endpoint")).rows, [
      { owner_id: bob, endpoint: "https://web.push.apple.com/QAbc" },
    ]);
  } finally {
    await db.close();
  }
});

test("browsers can read but never create their delivery history, and server functions are not callable by them", async () => {
  const db = await database();
  try {
    await as(db, "service_role");
    await db.query("insert into push_deliveries (owner_id, schedule_id, occurrence_at) values ($1, 's', now()), ($2, 's', now())", [alice, bob]);
    await as(db, "authenticated", alice);
    assert.deepEqual((await db.query("select owner_id from push_deliveries")).rows, [{ owner_id: alice }]);
    await assert.rejects(() => db.query("insert into push_deliveries (owner_id, schedule_id, occurrence_at) values ($1, 'x', now())", [alice]), { code: "42501" });
    await assert.rejects(() => db.query("update push_deliveries set status = 'accepted'"), { code: "42501" });
    await assert.rejects(() => db.query("select * from claim_push_deliveries(10, 60, 5)"), { code: "42501" });
    await assert.rejects(() => db.query("select * from push_recipients()"), { code: "42501" });
  } finally {
    await db.close();
  }
});

test("the queue never hands one delivery to two runs, retries after a crash, and caps attempts", async () => {
  const db = await database();
  try {
    await as(db, "service_role");
    const plan = () => db.query(
      "insert into push_deliveries (owner_id, schedule_id, occurrence_at) values ($1, 'night', '2026-12-03T02:00:00Z') on conflict (owner_id, schedule_id, occurrence_at) do nothing",
      [alice]);
    await plan();
    await plan(); // a retried or overlapping planning run
    assert.equal((await db.query("select count(*)::int as n from push_deliveries")).rows[0].n, 1);

    const claim = async () => (await db.query("select id, attempts, status from claim_push_deliveries(10, 120, 3)")).rows;
    const [first] = await claim();
    assert.equal(first.attempts, 1);
    assert.equal(first.status, "sending");
    assert.deepEqual(await claim(), [], "a second run must not take a leased delivery");

    // The first run crashed: once its lease expires, the delivery can be taken again.
    await db.query("update push_deliveries set lease_until = now() - interval '1 second'");
    assert.equal((await claim())[0].attempts, 2);
    await db.query("update push_deliveries set lease_until = now() - interval '1 second'");
    assert.equal((await claim())[0].attempts, 3);
    await db.query("update push_deliveries set lease_until = now() - interval '1 second'");
    assert.deepEqual(await claim(), [], "out of attempts");
    assert.deepEqual((await db.query("select status, last_error from push_deliveries")).rows,
      [{ status: "failed", last_error: "Retry limit reached." }]);

    // Not yet due: left alone.
    await db.query("insert into push_deliveries (owner_id, schedule_id, occurrence_at, next_attempt_at) values ($1, 'later', now(), now() + interval '5 minutes')", [alice]);
    assert.deepEqual(await claim(), []);
  } finally {
    await db.close();
  }
});

test("recipients are accounts with a device; deleting an account removes everything", async () => {
  const db = await database();
  try {
    await as(db, "authenticated", alice);
    await db.query("insert into organizers (owner_id, mutation_id, payload) values ($1, $2, $3)",
      [alice, "20000000-0000-4000-8000-000000000001", JSON.stringify({ version: 2, ids: ["from-a-newer-version"], schedules: [] })]);
    await db.query("insert into push_preferences (time_zone) values ('Asia/Karachi')");
    await as(db, "authenticated", bob);
    await db.query("insert into push_preferences (time_zone) values ('UTC')"); // settings but no device
    await as(db, "authenticated", alice);
    await register(db, aliceDevice, fcm(1));

    await as(db, "service_role");
    const rows = (await db.query("select owner_id, time_zone, show_previews, organizer from push_recipients()")).rows;
    assert.deepEqual(rows, [{ owner_id: alice, time_zone: "Asia/Karachi", show_previews: false,
      organizer: { version: 2, ids: ["from-a-newer-version"], schedules: [] } }]);
    assert.equal((await db.query("select count(*)::int as n from push_recipients($1)", [[bob]])).rows[0].n, 0);

    const delivery = (await db.query("insert into push_deliveries (owner_id, schedule_id, occurrence_at) values ($1, 's', now()) returning id", [alice])).rows[0].id;
    const device = (await db.query("select id from push_subscriptions")).rows[0].id;
    await db.query("insert into push_delivery_attempts (delivery_id, owner_id, subscription_id, outcome, http_status) values ($1, $2, $3, 'accepted', 201)", [delivery, alice, device]);

    await db.exec("reset role");
    await db.query("delete from auth.users where id = $1", [alice]);
    for (const table of ["push_subscriptions", "push_preferences", "push_deliveries", "push_delivery_attempts", "organizers"]) {
      const { n } = (await db.query(`select count(*)::int as n from ${table} where owner_id = $1`, [alice])).rows[0];
      assert.equal(n, 0, table);
    }
  } finally {
    await db.close();
  }
});
