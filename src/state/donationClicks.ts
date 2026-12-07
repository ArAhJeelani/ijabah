import type { CommunityId } from "../data/ummahCorner";
import { sendDonationClick, supabase } from "./supabase";

const browserIds = new Map<string, string>();

export function trackDonationClick(community: CommunityId, destination: string) {
  if (!supabase || !globalThis.crypto?.randomUUID) return;
  const key = `ijabah.donation-browser.v1:${destination}`;
  let browserId = browserIds.get(destination);
  if (!browserId) {
    try {
      const saved = localStorage.getItem(key);
      if (saved && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(saved)) browserId = saved;
    } catch {
      // Storage restrictions limit deduplication to this page session.
    }
    browserId ??= crypto.randomUUID();
    browserIds.set(destination, browserId);
    try { localStorage.setItem(key, browserId); } catch { /* Keep this page's ID. */ }
  }
  sendDonationClick(community, destination, browserId);
}
