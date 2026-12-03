// Edge Function behind the "Send a test notification" button.
//
// The caller is identified ONLY from their Supabase access token. The request body is
// ignored, so a caller cannot choose a recipient, a device or an endpoint: the test goes
// to the caller's own registered devices and nobody else's. One test per minute.
import { createClient } from "npm:@supabase/supabase-js@2";
import { sendTest } from "../_shared/dispatch.ts";
import { corsHeaders, json, required, senderFromEnv } from "../_shared/env.ts";
import { supabaseStore } from "../_shared/supabaseStore.ts";

const get = (name: string) => Deno.env.get(name);

Deno.serve(async (request) => {
  const allowed = (get("APP_ORIGINS") ?? "").split(",").map(origin => origin.trim()).filter(Boolean);
  const cors = corsHeaders(request.headers.get("Origin"), allowed);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, cors);

  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Sign in to send a test notification." }, 401, cors);
  try {
    const client = createClient(required(get, "SUPABASE_URL"), required(get, "SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) return json({ error: "Sign in to send a test notification." }, 401, cors);

    const result = await sendTest(supabaseStore(client), senderFromEnv(get), data.user.id, Date.now());
    if (result.status === "rate-limited") return json({ error: "Please wait a minute between test notifications." }, 429, cors);
    // "accepted" means a push service took the message. Whether it appeared is something
    // only the person holding the device can confirm.
    return json({ status: result.status, devices: result.devices, reason: result.reason ?? null }, 200, cors);
  } catch (error) {
    console.error(JSON.stringify({ level: "error", message: "Test notification failed", error: String(error) }));
    return json({ error: "The test notification could not be sent." }, 500, cors);
  }
});
