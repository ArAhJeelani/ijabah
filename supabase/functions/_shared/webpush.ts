// Sending a Web Push message, using only the standard WebCrypto API (available in Deno,
// Node and browsers), so no third-party library runs on the server.
//
// Two standards are involved:
//
//  * RFC 8291 (message encryption). The browser gave us a public key (p256dh) and a
//    secret (auth) when it subscribed. We encrypt the notification so that only that
//    browser can read it; the push service (Google, Apple, Mozilla, Microsoft) only
//    forwards opaque bytes.
//
//  * RFC 8292 (VAPID). We sign a short-lived token with our VAPID private key. The push
//    service checks it against the public key the browser subscribed with, so nobody
//    else can push to our users even if they learn a subscription endpoint.
//
// The VAPID private key exists only in the Edge Function's secrets. The browser only
// ever sees the public key.

export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export interface VapidKeys { publicKey: string; privateKey: string; subject: string }
export interface SendOptions { ttlSeconds: number; topic?: string; urgency?: "very-low" | "low" | "normal" | "high" }
export interface PushResponse { status: number; retryAfterSeconds?: number; detail?: string }
export interface PushSender { send(target: PushTarget, payload: string, options: SendOptions): Promise<PushResponse> }

// Byte arrays backed by an ordinary ArrayBuffer, which is what WebCrypto accepts.
type Bytes = Uint8Array<ArrayBuffer>;
const encoder = new TextEncoder();
const RECORD_SIZE = 4096;
export const MAX_PAYLOAD_BYTES = 3000; // well under the 4 KB push services accept

// Push services we deliver to. Restricting endpoints to these hosts means a stored
// subscription can never make the server send requests to an arbitrary address.
// The database enforces the same list when a subscription is registered.
const pushHosts = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge on Android, Samsung Internet, Opera, Brave
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)*push\.apple\.com$/, // Safari and Home Screen apps on iOS
  /^([a-z0-9-]+\.)*notify\.windows\.com$/, // Edge on Windows
];

export function allowedEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      pushHosts.some(host => host.test(url.hostname));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------
// Byte helpers

export function base64UrlEncode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text: string): Bytes {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Invalid base64url text.");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const info = (label: string) => encoder.encode(`${label}\0`);

/** HKDF-SHA-256 (extract then expand) to `length` bytes. */
export async function hkdf(salt: Bytes, secret: Bytes, context: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: context }, key, length * 8));
}

// ---------------------------------------------------------------------------------------
// RFC 8291 message encryption ("aes128gcm" content coding, single record)

export async function encryptPayload(
  plaintext: Uint8Array, p256dh: string, authSecret: string,
  fixed?: { salt: Bytes; serverKeys: CryptoKeyPair },
) {
  if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error("Push payload is too large.");
  const receiverPublic = base64UrlDecode(p256dh);
  const auth = base64UrlDecode(authSecret);
  if (receiverPublic.length !== 65 || receiverPublic[0] !== 4) throw new Error("Invalid subscription key.");
  if (auth.length !== 16) throw new Error("Invalid subscription secret.");

  // A fresh key pair per message, so messages cannot be linked to each other.
  const serverKeys = fixed?.serverKeys ?? await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const serverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const receiverKey = await crypto.subtle.importKey("raw", receiverPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: receiverKey }, serverKeys.privateKey, 256));

  const keyMaterial = await hkdf(auth, shared, concat(info("WebPush: info"), receiverPublic, serverPublic), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const contentKey = await hkdf(salt, keyMaterial, info("Content-Encoding: aes128gcm"), 16);
  const nonce = await hkdf(salt, keyMaterial, info("Content-Encoding: nonce"), 12);

  const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last (and only) record.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));

  const header = new Uint8Array(16 + 4 + 1 + serverPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = serverPublic.length;
  header.set(serverPublic, 21);
  return concat(header, ciphertext);
}

// ---------------------------------------------------------------------------------------
// RFC 8292 VAPID authorization

const signingKeys = new Map<string, Promise<CryptoKey>>();

function signingKey(keys: VapidKeys) {
  let key = signingKeys.get(keys.publicKey);
  if (!key) {
    const publicKey = base64UrlDecode(keys.publicKey);
    if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error("VAPID_PUBLIC_KEY is not a P-256 public key.");
    key = crypto.subtle.importKey("jwk", {
      kty: "EC", crv: "P-256", d: keys.privateKey,
      x: base64UrlEncode(publicKey.slice(1, 33)), y: base64UrlEncode(publicKey.slice(33, 65)),
    }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    signingKeys.set(keys.publicKey, key);
  }
  return key;
}

export async function vapidAuthorization(endpoint: string, keys: VapidKeys, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(encoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: keys.subject,
  })));
  const unsigned = `${header}.${claims}`;
  // WebCrypto's ECDSA signature is already the 64-byte r||s form that JWTs use.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(keys), encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${base64UrlEncode(signature)}, k=${keys.publicKey}`;
}

// ---------------------------------------------------------------------------------------
// The real sender

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function createWebPushSender(keys: VapidKeys, fetchImpl: Fetch = fetch, timeoutMs = 10_000): PushSender {
  if (!/^(mailto:|https:\/\/)/.test(keys.subject)) throw new Error("VAPID_SUBJECT must start with mailto: or https://");
  return {
    async send(target, payload, options) {
      if (!allowedEndpoint(target.endpoint)) return { status: 400, detail: "Endpoint is not a supported push service." };
      const body = await encryptPayload(encoder.encode(payload), target.p256dh, target.auth);
      const headers: Record<string, string> = {
        Authorization: await vapidAuthorization(target.endpoint, keys),
        TTL: String(options.ttlSeconds),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        Urgency: options.urgency ?? "normal",
      };
      // A Topic lets the push service replace an undelivered copy of the same message
      // instead of queueing a duplicate (at most 32 URL-safe characters).
      if (options.topic) headers.Topic = options.topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
      try {
        const response = await fetchImpl(target.endpoint, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
        const retryHeader = response.headers.get("Retry-After");
        const retryAfter = retryHeader === null ? NaN : Number(retryHeader); // Number(null) would be 0
        const detail = response.ok ? undefined : (await response.text().catch(() => "")).slice(0, 200);
        await response.body?.cancel().catch(() => undefined);
        return { status: response.status, retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : undefined, detail };
      } catch (error) {
        return { status: 0, detail: error instanceof Error ? error.name : "NetworkError" };
      }
    },
  };
}
