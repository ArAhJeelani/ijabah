// Generate a VAPID key pair for Web Push (RFC 8292) using Node's built-in WebCrypto.
// Prints the keys; writes nothing to disk. Run once per environment:
//   node scripts/generate-vapid-keys.mjs
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
const privateKey = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;
console.log(`Public key  (browser, .env.local and Edge Function secret):
  VITE_VAPID_PUBLIC_KEY=${publicKey}
  VAPID_PUBLIC_KEY=${publicKey}

Private key (Edge Function secret ONLY; never commit it or put it in a VITE_ variable):
  VAPID_PRIVATE_KEY=${privateKey}

Changing these keys later disconnects every subscribed device until it re-enables notifications.`);
