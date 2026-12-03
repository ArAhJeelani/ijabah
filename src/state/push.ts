// Browser side of push reminders.
//
// How a device starts receiving reminders:
//   1. The user presses "Enable notifications" (browsers only allow the permission
//      prompt after a user action, and asking unprompted is rude).
//   2. The browser creates a push subscription bound to Ijabah's VAPID PUBLIC key. It
//      contains an endpoint URL at the browser vendor's push service plus encryption keys.
//   3. The subscription is stored in Supabase (push_subscriptions) for the signed-in
//      account, through a database function that enforces ownership.
// From then on the server sends reminders to that endpoint; this page does not need to
// be open. The VAPID PRIVATE key never reaches the browser.
//
// Everything that touches the browser or Supabase goes through the PushBrowser and
// PushBackend interfaces below, so the logic can be tested without either.
import type { SupabaseClient } from "@supabase/supabase-js";

export type PushAvailability = "ready" | "not-configured" | "insecure" | "unsupported" | "ios-install" | "denied";

export interface PushEnvironment {
  secure: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notifications: boolean;
  permission: NotificationPermission | "unsupported";
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean; // opened as an installed app
  vapidKey: string | undefined;
}

export function isAppleMobile(userAgent: string, maxTouchPoints: number) {
  // iPadOS reports a Mac user agent, but Macs have no touch screen.
  return /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

export function pushAvailability(env: PushEnvironment): PushAvailability {
  if (!env.vapidKey) return "not-configured";
  // iOS and iPadOS (16.4+) offer web push only to sites added to the Home Screen and
  // opened from that icon. In a Safari tab the APIs are simply missing.
  if (isAppleMobile(env.userAgent, env.maxTouchPoints) && !env.standalone) return "ios-install";
  if (!env.secure) return "insecure";
  if (!env.serviceWorker || !env.pushManager || !env.notifications) return "unsupported";
  if (env.permission === "denied") return "denied";
  return "ready";
}

export const availabilityMessages: Record<Exclude<PushAvailability, "ready">, string> = {
  "not-configured": "Reminder notifications are not set up for this version of Ijabah yet.",
  insecure: "Notifications need the secure (https) version of Ijabah.",
  unsupported: "This browser can’t receive notifications from websites. Your schedules still appear in your calendar.",
  "ios-install": "On iPhone and iPad, notifications work only in the Home Screen app: tap Share, choose “Add to Home Screen”, open Ijabah from that icon, then enable notifications here. Requires iOS 16.4 or later.",
  denied: "Notifications are blocked for Ijabah in this browser. Allow them in your browser’s site settings, then return here.",
};

// ---------------------------------------------------------------------------------------

export function applicationServerKey(key: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("The VAPID public key is not base64url text.");
  const binary = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((key.length + 3) % 4));
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error("The VAPID public key is not a P-256 public key.");
  return bytes;
}

function sameBytes(a: ArrayBuffer | null | undefined, b: Uint8Array) {
  if (!a) return true; // unknown: assume it matches rather than discard a working subscription
  const view = new Uint8Array(a);
  return view.length === b.length && view.every((byte, i) => byte === b[i]);
}

export interface SubscriptionFields { endpoint: string; p256dh: string; auth: string }

export function subscriptionFields(json: { endpoint?: string; keys?: Record<string, string> }): SubscriptionFields {
  const endpoint = json.endpoint, p256dh = json.keys?.p256dh, auth = json.keys?.auth;
  if (!endpoint || !/^https:\/\//.test(endpoint) || !p256dh || !auth) throw new Error("The browser returned an incomplete push subscription.");
  return { endpoint, p256dh, auth };
}

export function validQuietHours(start: string, end: string) {
  if (!start && !end) return true;
  const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
  return clock.test(start) && clock.test(end) && start !== end;
}

const deviceKey = "ijabah.push.device";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A random ID for this browser, so re-enabling replaces its subscription instead of duplicating it. */
export function deviceId(storage: Pick<Storage, "getItem" | "setItem"> | null) {
  try {
    const saved = storage?.getItem(deviceKey);
    if (saved && uuid.test(saved)) return saved;
    const created = crypto.randomUUID();
    storage?.setItem(deviceKey, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

// ---------------------------------------------------------------------------------------

export interface SubscriptionLike {
  endpoint: string;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): { endpoint?: string; keys?: Record<string, string> };
  unsubscribe(): Promise<boolean>;
}
export interface RegistrationLike {
  pushManager: {
    getSubscription(): Promise<SubscriptionLike | null>;
    subscribe(options: { userVisibleOnly: true; applicationServerKey: Uint8Array }): Promise<SubscriptionLike>;
  };
}
export interface PushBrowser {
  requestPermission(): Promise<NotificationPermission>;
  /** The active service worker registration, or undefined (for example in development). */
  registration(): Promise<RegistrationLike | undefined>;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  userAgent: string;
}

export interface PushPreferences { timeZone: string; quietStart: string | null; quietEnd: string | null; showPreviews: boolean }

export interface PushBackend {
  register(fields: SubscriptionFields & { deviceId: string; userAgent: string }): Promise<void>;
  unregister(endpoint: string): Promise<void>;
  /** This browser's stored subscription (looked up by device ID), if any. */
  registeredEndpoint(deviceId: string): Promise<string | null>;
  loadPreferences(): Promise<PushPreferences | null>;
  savePreferences(preferences: PushPreferences): Promise<void>;
  sendTest(): Promise<string>;
}

export type EnableResult = "enabled" | "denied" | "dismissed" | "no-service-worker";

export async function enablePush(browser: PushBrowser, backend: PushBackend, key: string, timeZone: string): Promise<EnableResult> {
  const serverKey = applicationServerKey(key);
  const permission = await browser.requestPermission();
  if (permission === "denied") return "denied";
  if (permission !== "granted") return "dismissed";
  const registration = await browser.registration();
  if (!registration) return "no-service-worker";

  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameBytes(subscription.options?.applicationServerKey, serverKey)) {
    // Made with a different (older) VAPID key: our server could not send to it.
    await subscription.unsubscribe();
    subscription = null;
  }
  // userVisibleOnly: every push must show a notification (browsers require this).
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey });
  const fields = subscriptionFields(subscription.toJSON());

  // Settings first, so the server never sees a device without a time zone.
  const preferences = await backend.loadPreferences();
  if (!preferences) await backend.savePreferences({ timeZone, quietStart: null, quietEnd: null, showPreviews: false });
  await backend.register({ ...fields, deviceId: deviceId(browser.storage), userAgent: browser.userAgent.slice(0, 512) });
  return "enabled";
}

/**
 * Stop reminders on this device. The server copy is removed first (it needs the signed-in
 * session); the browser subscription is removed even if that fails, and a later send to a
 * removed subscription is answered "gone", which deletes the server copy anyway.
 */
export async function disablePush(browser: PushBrowser, backend: PushBackend) {
  const registration = await browser.registration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  try {
    await backend.unregister(subscription.endpoint);
  } finally {
    await subscription.unsubscribe();
  }
}

export type DeviceState = "on" | "off";

/**
 * Whether this device currently receives reminders. If the browser replaced its
 * subscription (they occasionally rotate endpoints), the stored copy is updated.
 */
export async function deviceState(browser: PushBrowser, backend: PushBackend, permission: NotificationPermission | "unsupported"): Promise<DeviceState> {
  if (permission !== "granted") return "off";
  const registration = await browser.registration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return "off";
  const id = deviceId(browser.storage);
  const stored = await backend.registeredEndpoint(id);
  if (!stored) return "off"; // turned off, removed after errors, or moved to another account
  if (stored !== subscription.endpoint) {
    await backend.register({ ...subscriptionFields(subscription.toJSON()), deviceId: id, userAgent: browser.userAgent.slice(0, 512) });
  }
  return "on";
}

// ---------------------------------------------------------------------------------------
// Real implementations

export function browserPush(): PushBrowser {
  return {
    requestPermission: () => Notification.requestPermission(),
    async registration() {
      if (!("serviceWorker" in navigator)) return undefined;
      // The service worker is registered only in production builds (see main.tsx).
      return await navigator.serviceWorker.getRegistration() as RegistrationLike | undefined;
    },
    storage: (() => { try { return window.localStorage; } catch { return null; } })(),
    userAgent: navigator.userAgent,
  };
}

export function supabasePush(client: SupabaseClient): PushBackend {
  const fail = (error: unknown, message: string) => { if (error) throw new Error(message); };
  return {
    async register(fields) {
      const { error } = await client.rpc("register_push_subscription", {
        p_device_id: fields.deviceId, p_endpoint: fields.endpoint, p_p256dh: fields.p256dh,
        p_auth: fields.auth, p_user_agent: fields.userAgent,
      });
      fail(error, "This device could not be registered for reminders.");
    },
    async unregister(endpoint) {
      const { error } = await client.from("push_subscriptions").delete().eq("endpoint", endpoint);
      fail(error, "This device could not be removed from your reminders.");
    },
    async registeredEndpoint(id) {
      const { data, error } = await client.from("push_subscriptions").select("endpoint").eq("device_id", id).maybeSingle();
      fail(error, "Your reminder settings could not be loaded.");
      return (data as { endpoint: string } | null)?.endpoint ?? null;
    },
    async loadPreferences() {
      const { data, error } = await client.from("push_preferences")
        .select("time_zone,quiet_start,quiet_end,show_previews").maybeSingle();
      fail(error, "Your reminder settings could not be loaded.");
      if (!data) return null;
      const row = data as { time_zone: string; quiet_start: string | null; quiet_end: string | null; show_previews: boolean };
      return { timeZone: row.time_zone, quietStart: row.quiet_start?.slice(0, 5) ?? null, quietEnd: row.quiet_end?.slice(0, 5) ?? null, showPreviews: row.show_previews };
    },
    async savePreferences(preferences) {
      // owner_id is left out: the database fills it from the session (auth.uid()), and
      // the update half of an upsert is not allowed to change it.
      const { error } = await client.from("push_preferences").upsert({
        time_zone: preferences.timeZone, quiet_start: preferences.quietStart,
        quiet_end: preferences.quietEnd, show_previews: preferences.showPreviews,
      }, { onConflict: "owner_id" });
      fail(error, "Your reminder settings could not be saved.");
    },
    async sendTest() {
      const { data, error } = await client.functions.invoke("push-test", { method: "POST" });
      if (error) {
        const status = (error as { context?: Response }).context?.status;
        if (status === 429) return "Please wait a minute between test notifications.";
        throw new Error("The test notification could not be sent. Try again later.");
      }
      const result = data as { status?: string; devices?: { accepted?: number } };
      if (result.status === "accepted") {
        // A push service accepted it; only the person holding the device knows if it appeared.
        const count = result.devices?.accepted ?? 1;
        return `Test sent to ${count === 1 ? "your device" : `${count} devices`}. It should appear within a minute. If it doesn’t, check that notifications for Ijabah (or your browser) are allowed in your device settings.`;
      }
      if (result.status === "cancelled") return "No device is set up for reminders yet. Enable notifications first.";
      return "No device accepted the test notification. Try turning notifications off and on again on this device.";
    },
  };
}
