import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedEndpoint, base64UrlDecode, base64UrlEncode, concat, createWebPushSender, encryptPayload, hkdf,
  vapidAuthorization, type VapidKeys,
} from "../functions/_shared/webpush.ts";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** A browser's side of a subscription: its key pair and auth secret. */
async function browserSubscription() {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { keys, p256dh: base64UrlEncode(publicKey), auth: base64UrlEncode(auth), publicKey, authBytes: auth };
}

/** What the browser does on receipt (RFC 8291), written independently of the sender. */
async function browserDecrypt(body: Uint8Array, subscription: Awaited<ReturnType<typeof browserSubscription>>) {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idLength = body[20];
  const serverPublic = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  const serverKey = await crypto.subtle.importKey("raw", serverPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: serverKey }, subscription.keys.privateKey, 256));
  const label = (text: string) => encoder.encode(`${text}\0`);
  const ikm = await hkdf(subscription.authBytes, shared, concat(label("WebPush: info"), subscription.publicKey, serverPublic), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, label("Content-Encoding: aes128gcm"), 16), "AES-GCM", false, ["decrypt"]);
  const nonce = await hkdf(salt, ikm, label("Content-Encoding: nonce"), 12);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  assert.equal(padded.at(-1), 2, "last-record delimiter");
  return { recordSize, idLength, text: decoder.decode(padded.slice(0, -1)) };
}

async function vapidKeys(): Promise<VapidKeys & { verify: CryptoKey }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { publicKey: base64UrlEncode(raw), privateKey: jwk.d!, subject: "mailto:reminders@example.org", verify: pair.publicKey };
}

test("a payload encrypted for a subscription can be decrypted only by that browser", async () => {
  const browser = await browserSubscription();
  const message = JSON.stringify({ title: "Ijabah", body: "A moment set aside for your du’a." });
  const body = await encryptPayload(encoder.encode(message), browser.p256dh, browser.auth);
  const opened = await browserDecrypt(body, browser);
  assert.deepEqual(opened, { recordSize: 4096, idLength: 65, text: message });
  assert.ok(!decoder.decode(body).includes("du’a"), "the push service sees only ciphertext");

  const other = await browserSubscription();
  await assert.rejects(() => browserDecrypt(body, other));
  // Each message uses a fresh key and salt, so identical reminders are not linkable.
  const again = await encryptPayload(encoder.encode(message), browser.p256dh, browser.auth);
  assert.notDeepEqual(again.slice(0, 86), body.slice(0, 86));
});

test("malformed subscription keys and oversized payloads are refused before sending", async () => {
  const browser = await browserSubscription();
  await assert.rejects(() => encryptPayload(encoder.encode("x"), base64UrlEncode(new Uint8Array(10)), browser.auth), /subscription key/);
  await assert.rejects(() => encryptPayload(encoder.encode("x"), browser.p256dh, base64UrlEncode(new Uint8Array(8))), /subscription secret/);
  await assert.rejects(() => encryptPayload(new Uint8Array(3001), browser.p256dh, browser.auth), /too large/);
  assert.throws(() => base64UrlDecode("not/base64url+"));
});

test("the VAPID token is a valid ES256 JWT for the push service's origin, expiring within a day", async () => {
  const keys = await vapidKeys();
  const now = 1_800_000_000;
  const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, now);
  const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
  assert.ok(match);
  assert.equal(match[4], keys.publicKey);
  assert.deepEqual(JSON.parse(decoder.decode(base64UrlDecode(match[1]))), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(decoder.decode(base64UrlDecode(match[2])));
  assert.deepEqual(claims, { aud: "https://fcm.googleapis.com", exp: now + 43_200, sub: keys.subject });
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, keys.verify,
    base64UrlDecode(match[3]), encoder.encode(`${match[1]}.${match[2]}`));
  assert.equal(valid, true);
});

test("the sender posts an encrypted, authorized request and reports the push service's status", async () => {
  const keys = await vapidKeys();
  const browser = await browserSubscription();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const replies = [new Response(null, { status: 201 }), new Response("gone", { status: 410 }),
    new Response("slow down", { status: 429, headers: { "Retry-After": "120" } })];
  const sender = createWebPushSender(keys, async (url, init) => {
    calls.push({ url, init });
    const reply = replies.shift();
    if (!reply) throw new TypeError("network down");
    return reply;
  });
  const target = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: browser.p256dh, auth: browser.auth };
  // The dispatcher passes the delivery ID without hyphens; anything else unsafe is stripped.
  const options = { ttlSeconds: 3600, topic: "0b9d3c1e2f6a4c559a1e6d2c8b7f4e10!!" };

  assert.deepEqual(await sender.send(target, '{"title":"Ijabah"}', options), { status: 201, retryAfterSeconds: undefined, detail: undefined });
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(calls[0].url, target.endpoint);
  assert.equal(headers["Content-Encoding"], "aes128gcm");
  assert.equal(headers.TTL, "3600");
  assert.equal(headers.Topic, "0b9d3c1e2f6a4c559a1e6d2c8b7f4e10");
  assert.match(headers.Authorization, /^vapid t=/);
  assert.equal((await browserDecrypt(calls[0].init.body as Uint8Array, browser)).text, '{"title":"Ijabah"}');

  assert.equal((await sender.send(target, "{}", options)).status, 410);
  assert.deepEqual(await sender.send(target, "{}", options), { status: 429, retryAfterSeconds: 120, detail: "slow down" });
  assert.deepEqual(await sender.send(target, "{}", options), { status: 0, detail: "TypeError" });

  // Endpoints outside the known push services are never contacted.
  const before = calls.length;
  assert.equal((await sender.send({ ...target, endpoint: "https://169.254.169.254/latest" }, "{}", options)).status, 400);
  assert.equal(calls.length, before);
  assert.throws(() => createWebPushSender({ ...keys, subject: "someone" }), /VAPID_SUBJECT/);
});

test("only known push services are accepted as endpoints", () => {
  for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://web.push.apple.com/Qx", "https://api.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) {
    assert.equal(allowedEndpoint(ok), true, ok);
  }
  for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com",
    "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x", "https://pushapple.com/x", "not a url"]) {
    assert.equal(allowedEndpoint(bad), false, bad);
  }
});
