import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("the public recorder counts clicks and deduplicates browsers without exposing the tracker", async () => {
  const db = new PGlite();
  const destination = "https://www.msf.org/donate";
  const first = "35000000-0000-4000-8000-000000000001";
  const second = "35000000-0000-4000-8000-000000000002";
  const record = (community, browser, url = destination) =>
    db.query("select public.record_donation_link_click($1, $2, $3)", [community, url, browser]);

  try {
    await db.exec("create role anon; create role authenticated");
    const migration = new URL("../supabase/migrations/20261206000100_donation_link_clicks.sql", import.meta.url);
    await db.exec(await readFile(migration, "utf8"));
    await db.exec("set role anon");
    await record("sudan", first);
    await record("sudan", first);
    await record("congo", first);
    await record("congo", second);
    await assert.rejects(record("sudan", first, "https://example.com/donate"), { code: "23514" });
    await assert.rejects(db.query("select * from public.donation_link_clicks"), { code: "42501" });
    await assert.rejects(db.query("select * from public.donation_link_stats"), { code: "42501" });
    await db.exec("reset role; set role authenticated");
    await assert.rejects(db.query("select * from public.donation_link_stats"), { code: "42501" });
    await db.exec("reset role");
    const { rows } = await db.query(
      "select community, total_clicks::int, unique_browsers::int from public.donation_link_stats order by community",
    );
    assert.deepEqual(rows, [
      { community: "all", total_clicks: 4, unique_browsers: 2 },
      { community: "congo", total_clicks: 2, unique_browsers: 2 },
      { community: "sudan", total_clicks: 2, unique_browsers: 1 },
    ]);
  } finally {
    await db.close();
  }
});
