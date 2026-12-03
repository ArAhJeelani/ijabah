import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applicationServerKey, deviceId, deviceState, disablePush, enablePush, pushAvailability, subscriptionFields,
  validQuietHours, type PushBackend, type PushBrowser, type PushEnvironment, type PushPreferences, type SubscriptionLike,
} from "./push.ts";

const key = btoa(String.fromCharCode(4, ...new Array(64).fill(7))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const otherKey = new Uint8Array([4, ...new Array(64).fill(9)]).buffer;

const environment = (overrides: Partial<PushEnvironment> = {}): PushEnvironment => ({
  secure: true, serviceWorker: true, pushManager: true, notifications: true, permission: "default",
  userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/131", maxTouchPoints: 5, standalone: false, vapidKey: key, ...overrides,
});

test("push availability explains every case before asking for permission", () => {
  assert.equal(pushAvailability(environment()), "ready");
  assert.equal(pushAvailability(environment({ vapidKey: undefined })), "not-configured");
  assert.equal(pushAvailability(environment({ secure: false })), "insecure");
  assert.equal(pushAvailability(environment({ pushManager: false })), "unsupported");
  assert.equal(pushAvailability(environment({ permission: "denied" })), "denied");
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1";
  const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15";
  assert.equal(pushAvailability(environment({ userAgent: iphone, pushManager: false })), "ios-install");
  assert.equal(pushAvailability(environment({ userAgent: ipad, maxTouchPoints: 5, pushManager: false })), "ios-install");
  assert.equal(pushAvailability(environment({ userAgent: iphone, standalone: true })), "ready");
  assert.equal(pushAvailability(environment({ userAgent: ipad, maxTouchPoints: 0 })), "ready"); // a real Mac
});

class FakeSubscription implements SubscriptionLike {
  unsubscribed = false;
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer | null };
  constructor(endpoint: string, serverKey: ArrayBuffer | null) { this.endpoint = endpoint; this.options = { applicationServerKey: serverKey }; }
  toJSON() { return { endpoint: this.endpoint, keys: { p256dh: "p".repeat(87), auth: "a".repeat(22) } }; }
  async unsubscribe() { this.unsubscribed = true; return true; }
}

function fakes(permission: NotificationPermission = "granted", existing: FakeSubscription | null = null) {
  const store = new Map<string, string>();
  const calls: string[] = [];
  let current = existing;
  const registration = {
    pushManager: {
      getSubscription: async () => (current && !current.unsubscribed ? current : null),
      subscribe: async ({ applicationServerKey: serverKey }: { applicationServerKey: Uint8Array }) => {
        calls.push("subscribe");
        current = new FakeSubscription(`https://fcm.googleapis.com/fcm/send/${calls.length}`, serverKey.slice().buffer);
        return current;
      },
    },
  };
  const browser: PushBrowser & { hasWorker: boolean } = {
    hasWorker: true,
    requestPermission: async () => { calls.push("permission"); return permission; },
    registration: async () => (browser.hasWorker ? registration : undefined),
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } },
    userAgent: "test browser",
  };
  const server = { devices: new Map<string, string>(), preferences: null as PushPreferences | null, failUnregister: false };
  const backend: PushBackend = {
    async register(fields) { calls.push(`register ${fields.endpoint}`); server.devices.set(fields.deviceId, fields.endpoint); },
    async unregister(endpoint) {
      calls.push(`unregister ${endpoint}`);
      if (server.failUnregister) throw new Error("offline");
      for (const [id, value] of server.devices) if (value === endpoint) server.devices.delete(id);
    },
    async registeredEndpoint(id) { return server.devices.get(id) ?? null; },
    async loadPreferences() { return server.preferences; },
    async savePreferences(preferences) { calls.push("preferences"); server.preferences = preferences; },
    async sendTest() { return "sent"; },
  };
  return { browser, backend, server, calls, current: () => current };
}

test("enabling asks permission first and does nothing more if it is refused", async () => {
  for (const [permission, result] of [["denied", "denied"], ["default", "dismissed"]] as const) {
    const f = fakes(permission);
    assert.equal(await enablePush(f.browser, f.backend, key, "America/Toronto"), result);
    assert.deepEqual(f.calls, ["permission"]);
    assert.equal(f.server.devices.size, 0);
  }
  const noWorker = fakes();
  noWorker.browser.hasWorker = false;
  assert.equal(await enablePush(noWorker.browser, noWorker.backend, key, "UTC"), "no-service-worker");
});

test("enabling subscribes with the VAPID public key, saves the time zone, and registers this device", async () => {
  const f = fakes();
  assert.equal(await enablePush(f.browser, f.backend, key, "America/Toronto"), "enabled");
  assert.deepEqual(f.calls, ["permission", "subscribe", "preferences", "register https://fcm.googleapis.com/fcm/send/2"]);
  assert.deepEqual(f.server.preferences, { timeZone: "America/Toronto", quietStart: null, quietEnd: null, showPreviews: false });
  assert.deepEqual(new Uint8Array(f.current()!.options.applicationServerKey!), applicationServerKey(key));
  assert.equal(await deviceState(f.browser, f.backend, "granted"), "on");

  // Enabling again reuses the subscription and keeps existing settings: one device, one row.
  f.server.preferences = { timeZone: "Asia/Karachi", quietStart: "22:00", quietEnd: "06:00", showPreviews: true };
  await enablePush(f.browser, f.backend, key, "UTC");
  assert.equal(f.calls.filter(c => c === "subscribe").length, 1);
  assert.equal(f.server.devices.size, 1);
  assert.equal(f.server.preferences.timeZone, "Asia/Karachi");
});

test("a subscription made with a different VAPID key is replaced, since the server cannot use it", async () => {
  const old = new FakeSubscription("https://fcm.googleapis.com/fcm/send/old", otherKey);
  const f = fakes("granted", old);
  await enablePush(f.browser, f.backend, key, "UTC");
  assert.equal(old.unsubscribed, true);
  assert.notEqual(f.current(), old);
});

test("disabling removes the server copy and the browser subscription, even when offline", async () => {
  const f = fakes();
  await enablePush(f.browser, f.backend, key, "UTC");
  const subscription = f.current()!;
  await disablePush(f.browser, f.backend);
  assert.equal(f.server.devices.size, 0);
  assert.equal(subscription.unsubscribed, true);
  assert.equal(await deviceState(f.browser, f.backend, "granted"), "off");

  const offline = fakes();
  await enablePush(offline.browser, offline.backend, key, "UTC");
  offline.server.failUnregister = true;
  await assert.rejects(() => disablePush(offline.browser, offline.backend), /offline/);
  assert.equal(offline.current()!.unsubscribed, true, "the browser still stops receiving");
  await disablePush(offline.browser, offline.backend); // nothing left to do
});

test("device state follows the server copy, and a rotated browser endpoint is re-registered", async () => {
  const f = fakes();
  await enablePush(f.browser, f.backend, key, "UTC");
  assert.equal(await deviceState(f.browser, f.backend, "denied"), "off");
  // The browser rotated its subscription; the server still has the old endpoint.
  const id = [...f.server.devices.keys()][0];
  f.server.devices.set(id, "https://fcm.googleapis.com/fcm/send/stale");
  assert.equal(await deviceState(f.browser, f.backend, "granted"), "on");
  assert.equal(f.server.devices.get(id), f.current()!.endpoint);
  // Another account took over this browser, or the server removed it after errors.
  f.server.devices.clear();
  assert.equal(await deviceState(f.browser, f.backend, "granted"), "off");
});

test("helpers validate keys, subscriptions, quiet hours and the device ID", () => {
  assert.equal(applicationServerKey(key).length, 65);
  assert.throws(() => applicationServerKey("abc+/"), /base64url/);
  assert.throws(() => applicationServerKey("AAAA"), /P-256/);
  assert.throws(() => subscriptionFields({ endpoint: "https://x", keys: { p256dh: "k" } }), /incomplete/);
  assert.throws(() => subscriptionFields({ endpoint: "http://x", keys: { p256dh: "k", auth: "a" } }), /incomplete/);
  assert.equal(validQuietHours("", ""), true);
  assert.equal(validQuietHours("22:30", "06:00"), true);
  assert.equal(validQuietHours("22:30", ""), false);
  assert.equal(validQuietHours("06:00", "06:00"), false);
  assert.equal(validQuietHours("24:00", "06:00"), false);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  const first = deviceId(storage);
  assert.equal(deviceId(storage), first);
  store.set("ijabah.push.device", "tampered");
  assert.notEqual(deviceId(storage), "tampered");
  assert.match(deviceId(null), /^[0-9a-f-]{36}$/);
});
