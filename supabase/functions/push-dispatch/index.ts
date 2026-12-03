// Edge Function called once a minute by Supabase Cron (pg_cron + pg_net). It is not
// meant for browsers: it accepts only requests carrying the PUSH_CRON_SECRET header, and
// it takes no input at all — recipients come only from the database, never the request.
//
// Deploy with JWT verification off (Cron sends the shared secret instead of a user token):
//   supabase functions deploy push-dispatch --no-verify-jwt
import { createClient } from "npm:@supabase/supabase-js@2";
import { dispatch } from "../_shared/dispatch.ts";
import { json, required, sameSecret, senderFromEnv } from "../_shared/env.ts";
import { supabaseStore } from "../_shared/supabaseStore.ts";

const get = (name: string) => Deno.env.get(name);
let running = false;

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!sameSecret(request.headers.get("x-cron-secret"), required(get, "PUSH_CRON_SECRET"))) {
    return json({ error: "Unauthorized." }, 401);
  }
  // Overlapping runs are safe (the queue is idempotent), but there is no benefit in two
  // in the same worker, so a second call while one is running returns immediately.
  if (running) return json({ skipped: "A run is already in progress." }, 202);
  running = true;
  try {
    const client = createClient(required(get, "SUPABASE_URL"), required(get, "SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const log = {
      info: (message: string, data?: unknown) => console.log(JSON.stringify({ level: "info", message, data })),
      warn: (message: string, data?: unknown) => console.warn(JSON.stringify({ level: "warn", message, data })),
    };
    const summary = await dispatch(supabaseStore(client), senderFromEnv(get), Date.now(), log);
    return json(summary);
  } catch (error) {
    console.error(JSON.stringify({ level: "error", message: "Dispatch failed", error: String(error) }));
    return json({ error: "Dispatch failed." }, 500);
  } finally {
    running = false;
  }
});
