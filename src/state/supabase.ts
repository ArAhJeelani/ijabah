import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

function supportedUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname));
  } catch {
    return false;
  }
}

export const supabase = url && key?.startsWith("sb_publishable_") && supportedUrl(url)
  ? createClient(url, key, {
      auth: { flowType: "pkce", detectSessionInUrl: false, persistSession: true, autoRefreshToken: true },
      global: {
        fetch: (input, init) => fetch(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
            : AbortSignal.timeout(15000),
        }),
      },
    })
  : null;

// Public telemetry uses the publishable key and leaves the signed-in session out.
export function sendDonationClick(community: string, destination: string, browserId: string) {
  if (!supabase || !url || !key) return;
  void fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/record_donation_link_click`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ p_community: community, p_destination: destination, p_browser_id: browserId }),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    keepalive: true,
  }).catch(() => {
    // A failed count must never interrupt opening the donation link.
  });
}
