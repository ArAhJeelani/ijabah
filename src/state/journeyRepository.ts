// Talks to the three journey tables in Supabase. Row Level Security on the server makes
// sure each request can only ever see or change the signed-in owner's own rows.
import { defaultPrefs, emptyJourney, type JourneyOp, type JourneyState } from "./journey";
import { supabase } from "./supabase";

/** `permanent` errors (the server refused the change) are dropped; others are retried later. */
export class JourneyError extends Error {
  constructor(message: string, readonly permanent: boolean) { super(message); }
}

// PostgreSQL and PostgREST codes mean the server answered and refused. A missing code means
// the request never got an answer (offline, timeout), so it is worth trying again.
const failure = (error: { code?: string; message?: string }, message: string) =>
  new JourneyError(message, Boolean(error.code) && !/^(08|53|57|PGRST00)/.test(error.code!));

const page = 1000;

async function readAll<Row>(table: string, columns: string, order: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase!.from(table).select(columns).order(order).order("id").range(from, from + page - 1);
    if (error) throw failure(error, "Could not load your journey.");
    rows.push(...(data as Row[]));
    if (data.length < page) return rows;
  }
}

type MomentRow = { id: string; local_day: string; recorded_at: string; time_zone: string };
type ReflectionRow = { id: string; body: string; local_day: string | null; created_at: string; updated_at: string };

export async function readJourney(): Promise<JourneyState> {
  const [moments, reflections, prefs] = await Promise.all([
    readAll<MomentRow>("journey_moments", "id,local_day,recorded_at,time_zone", "recorded_at"),
    readAll<ReflectionRow>("journey_reflections", "id,body,local_day,created_at,updated_at", "created_at"),
    supabase!.from("journey_preferences").select("tracking_enabled,hide_streaks").maybeSingle(),
  ]);
  if (prefs.error) throw failure(prefs.error, "Could not load your journey settings.");
  return {
    ...emptyJourney(),
    moments: moments.map(row => ({
      id: row.id, day: row.local_day, recordedAt: new Date(row.recorded_at).toISOString(), timeZone: row.time_zone,
    })),
    reflections: reflections.map(row => ({
      id: row.id, body: row.body, day: row.local_day, createdAt: row.created_at, updatedAt: row.updated_at,
    })),
    prefs: prefs.data
      ? { trackingEnabled: prefs.data.tracking_enabled, hideStreaks: prefs.data.hide_streaks }
      : { ...defaultPrefs },
  };
}

export async function sendJourneyOp(owner: string, op: JourneyOp): Promise<void> {
  const db = supabase!;
  let result: { error: { code?: string; message?: string } | null };
  switch (op.kind) {
    case "add-moment":
      // ignoreDuplicates = "on conflict do nothing": re-sending after a timeout is safe.
      result = await db.from("journey_moments").upsert({
        id: op.moment.id, local_day: op.moment.day, recorded_at: op.moment.recordedAt, time_zone: op.moment.timeZone,
      }, { onConflict: "id", ignoreDuplicates: true });
      break;
    case "move-moment":
      result = await db.from("journey_moments").update({ local_day: op.day }).eq("id", op.id);
      break;
    case "delete-moment":
      result = await db.from("journey_moments").delete().eq("id", op.id);
      break;
    case "add-reflection":
      result = await db.from("journey_reflections").upsert({
        id: op.reflection.id, body: op.reflection.body, local_day: op.reflection.day,
      }, { onConflict: "id", ignoreDuplicates: true });
      break;
    case "edit-reflection":
      result = await db.from("journey_reflections").update({ body: op.body }).eq("id", op.id);
      break;
    case "delete-reflection":
      result = await db.from("journey_reflections").delete().eq("id", op.id);
      break;
    case "prefs":
      // owner_id is filled in by the database (auth.uid()), never sent by the browser.
      result = await db.from("journey_preferences").upsert({
        tracking_enabled: op.prefs.trackingEnabled, hide_streaks: op.prefs.hideStreaks,
      }, { onConflict: "owner_id" });
      break;
    case "delete-all": {
      for (const table of ["journey_moments", "journey_reflections", "journey_preferences"]) {
        const { error } = await db.from(table).delete().eq("owner_id", owner);
        if (error) throw failure(error, "Could not delete your journey.");
      }
      return;
    }
  }
  if (result.error) throw failure(result.error, "Could not save that change to your journey.");
}
