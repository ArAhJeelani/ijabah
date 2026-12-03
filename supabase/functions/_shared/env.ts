// Configuration shared by the Edge Functions. Secrets are read from the Edge Function
// environment (set with `supabase secrets set`), never from the browser build.
import { createWebPushSender, type VapidKeys } from "./webpush.ts";

export function required(get: (name: string) => string | undefined, name: string) {
  const value = get(name)?.trim();
  if (!value) throw new Error(`Missing Edge Function secret ${name}.`);
  return value;
}

export function vapidKeys(get: (name: string) => string | undefined): VapidKeys {
  return {
    publicKey: required(get, "VAPID_PUBLIC_KEY"),
    privateKey: required(get, "VAPID_PRIVATE_KEY"),
    subject: required(get, "VAPID_SUBJECT"),
  };
}

export const senderFromEnv = (get: (name: string) => string | undefined) => createWebPushSender(vapidKeys(get));

/** Compare secrets in constant time, so response timing does not reveal how much matched. */
export function sameSecret(given: string | null, expected: string) {
  const a = new TextEncoder().encode(given ?? "");
  const b = new TextEncoder().encode(expected);
  let difference = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) difference |= (a[i] ?? 0) ^ b[i];
  return difference === 0 && b.length > 0;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

/** CORS for the browser-facing function. Only the configured app origins are allowed. */
export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
  if (origin && allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
