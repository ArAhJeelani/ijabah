import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const alice = "10000000-0000-4000-8000-000000000001";
const bob = "10000000-0000-4000-8000-000000000002";
const m1 = "30000000-0000-4000-8000-000000000001";
const m2 = "30000000-0000-4000-8000-000000000002";
const r1 = "40000000-0000-4000-8000-000000000001";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    insert into auth.users values ('${alice}'), ('${bob}');
  `);
  await db.exec(await readFile(new URL("../supabase/migrations/20261203000100_journey.sql", import.meta.url), "utf8"));
  const as = async (id) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  };
  return { db, as };
}

const record = (db, id, day = "2026-12-01", zone = "America/Toronto", at = "now()") => db.query(
  `insert into journey_moments (id, local_day, recorded_at, time_zone) values ($1, $2, ${at}, $3)
   on conflict (id) do nothing`,
  [id, day, zone],
);

test("journey moments belong to their owner and cannot be read or changed by anyone else", async () => {
  const { db, as } = await database();
  try {
    await as(alice);
    await record(db, m1);
    // Retrying the same tap (same browser-generated id) never creates a second moment.
    await record(db, m1);
    assert.equal((await db.query("select count(*)::int as n from journey_moments")).rows[0].n, 1);
    assert.equal((await db.query("select owner_id from journey_moments")).rows[0].owner_id, alice);
    // Only the day can be corrected; owner, instant and id are fixed.
    await assert.rejects(() => db.query("update journey_moments set owner_id = $1", [bob]), { code: "42501" });
    await assert.rejects(() => db.query("update journey_moments set recorded_at = now() - interval '9 days'"), { code: "42501" });
    assert.equal((await db.query("update journey_moments set local_day = '2026-11-30' where id = $1", [m1])).affectedRows, 1);
    // Recording for someone else is refused.
    await assert.rejects(() => db.query(
      "insert into journey_moments (id, owner_id, local_day, recorded_at, time_zone) values ($1, $2, '2026-12-01', now(), 'UTC')",
      [m2, bob]), { code: "42501" });

    await as(bob);
    assert.deepEqual((await db.query("select * from journey_moments")).rows, []);
    assert.equal((await db.query("update journey_moments set local_day = '2026-11-01'")).affectedRows, 0);
    assert.equal((await db.query("delete from journey_moments")).affectedRows, 0);
    // Bob cannot claim Alice's moment id either.
    await record(db, m1);
    assert.deepEqual((await db.query("select * from journey_moments")).rows, []);

    await db.exec("reset role; set role anon");
    await assert.rejects(() => db.query("select * from journey_moments"), { code: "42501" });

    await as(alice);
    assert.equal((await db.query("select local_day::text as day from journey_moments")).rows[0].day, "2026-11-30");
    assert.equal((await db.query("delete from journey_moments where id = $1", [m1])).affectedRows, 1);
  } finally {
    await db.close();
  }
});

test("journey moments reject future days, future instants, unknown zones and runaway taps", async () => {
  const { db, as } = await database();
  try {
    await as(alice);
    await assert.rejects(() => record(db, m1, "2999-01-01"), { code: "22023" });
    await assert.rejects(() => record(db, m1, "2026-12-01", "Mars/Olympus"), { code: "22023" });
    await assert.rejects(() => record(db, m1, "2026-12-01", "UTC", "now() + interval '1 day'"), { code: "22023" });
    await record(db, m1, "2026-12-01", "UTC");
    await assert.rejects(() => db.query("update journey_moments set local_day = '2999-01-01'"), { code: "22023" });
    for (let index = 0; index < 49; index++)
      await record(db, `30000000-0000-4000-8000-1${String(index).padStart(11, "0")}`, "2026-12-01", "UTC");
    await assert.rejects(() => record(db, m2, "2026-12-01", "UTC"), { code: "22023" });
  } finally {
    await db.close();
  }
});

test("reflections and settings stay private and disappear with the account", async () => {
  const { db, as } = await database();
  try {
    await as(alice);
    await db.query("insert into journey_reflections (id, body, local_day) values ($1, 'A private note', '2026-12-01')", [r1]);
    await assert.rejects(() => db.query("insert into journey_reflections (id, body) values ($1, '   ')", [m2]), { code: "23514" });
    await assert.rejects(() => db.query("insert into journey_reflections (id, body) values ($1, $2)", [m2, "x".repeat(2001)]), { code: "23514" });
    await db.query("update journey_reflections set body = 'Edited note' where id = $1", [r1]);
    await db.query("insert into journey_preferences (hide_streaks) values (true) on conflict (owner_id) do update set hide_streaks = excluded.hide_streaks");
    await db.query("insert into journey_preferences (tracking_enabled) values (false) on conflict (owner_id) do update set tracking_enabled = excluded.tracking_enabled");
    assert.deepEqual((await db.query("select tracking_enabled, hide_streaks from journey_preferences")).rows,
      [{ tracking_enabled: false, hide_streaks: true }]);
    await record(db, m1);

    await as(bob);
    assert.deepEqual((await db.query("select * from journey_reflections")).rows, []);
    assert.deepEqual((await db.query("select * from journey_preferences")).rows, []);
    assert.equal((await db.query("update journey_reflections set body = 'hijack'")).affectedRows, 0);
    await assert.rejects(() => db.query("insert into journey_preferences (owner_id) values ($1)", [alice]), { code: "42501" });

    await as(alice);
    assert.equal((await db.query("select body from journey_reflections")).rows[0].body, "Edited note");

    // Account deletion removes every journey row.
    await db.exec("reset role");
    await db.query("delete from auth.users where id = $1", [alice]);
    for (const table of ["journey_moments", "journey_reflections", "journey_preferences"])
      assert.equal((await db.query(`select count(*)::int as n from ${table}`)).rows[0].n, 0, table);
  } finally {
    await db.close();
  }
});
