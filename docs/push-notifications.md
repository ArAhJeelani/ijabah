# Push reminders

Signed-in users can receive a notification when a scheduled du’a is due, even when Ijabah is closed, on browsers and devices that support Web Push. **Status: implemented and tested locally with mocked push services. Not verified in production until a real notification is received on a test device (section E).**

## How it works

```
 Browser (React PWA)                       Supabase                                   Push service
 ───────────────────                       ────────                                   ────────────
 "Enable notifications" ──subscribe──▶ browser push service gives an endpoint + keys
        │ register_push_subscription()
        └──────────────────────────────▶ push_subscriptions (one row per device, RLS)
 Calendar schedules ──(existing sync)──▶ organizers.payload (unchanged)
                                        push_preferences (time zone, quiet hours, previews)

 pg_cron, every minute ──pg_net POST + secret──▶ Edge Function push-dispatch
                                        1 plan:  due occurrences → push_deliveries (UNIQUE key)
                                        2 claim: FOR UPDATE SKIP LOCKED + lease
                                        3 check: schedule still exists, unpaused, same time
                                        4 send:  encrypt (RFC 8291) + VAPID (RFC 8292) ──▶ FCM / Apple / Mozilla / WNS
                                        5 record: push_delivery_attempts, status            │
 Service worker "push" event ◀─────────────────────────────────────────────────────────────┘
   shows notification; tap opens /calendar?date=…
```

Key decisions:

- **Schedules stay in the organizer document.** The dispatcher reads them; it never writes the organizer. Editing, pausing or deleting a schedule changes reminders with no second copy to keep in sync, and du’a IDs from newer app versions are never touched.
- **Exactly one queue row per occurrence.** `push_deliveries` has `UNIQUE (owner_id, schedule_id, occurrence_at)`, so repeated or overlapping runs cannot create a second send. Rows are claimed with `FOR UPDATE SKIP LOCKED` and a two-minute lease. Finishing a row checks `status = 'sending'` and the attempt number, so a run whose lease expired cannot overwrite a newer run's result.
- **Retries only when nothing was accepted.** If any device accepted a reminder, it is never re-sent; devices that already have it would get a duplicate. Temporary failures (429, 5xx, network) back off 1, 2, 4 and 8 minutes, up to 5 attempts. Nothing is sent more than 2 hours late. After an outage, only the last 15 minutes are caught up.
- **"Accepted", not "delivered".** A push service's `201` means it accepted the message. It does not mean the device showed it, so the history never says "delivered".
- **Time zones are explicit.** Each account has an IANA zone (for example `America/Toronto`). On the spring-forward day, a skipped time such as 02:30 is sent at 03:30. On the fall-back day, a repeated time such as 01:30 is sent once, at the first occurrence.
- **Private by default.** Lock-screen text is "A moment set aside for your du’a." unless the user turns on previews. Previews can show personal du’a titles, collection names and notes. Catalog du’a text is not on the server, so it never appears.
- **Secrets stay server-side.** The VAPID private key, the service-role key and the cron secret exist only as Edge Function secrets or in Vault. The browser gets only the VAPID public key (`VITE_VAPID_PUBLIC_KEY`).
- **No paid vendor.** Web Push is delivered free by each browser vendor's push service. Encryption uses only WebCrypto, so there are no third-party server dependencies.

Files:

| Area | Files |
|---|---|
| Database | `supabase/migrations/20261202000100_push_reminders.sql` |
| Cron setup (run once, not a migration) | `supabase/setup/push-cron.sql` |
| Edge Functions | `supabase/functions/push-dispatch/`, `supabase/functions/push-test/`, `supabase/functions/_shared/` |
| Browser | `src/state/push.ts`, `src/components/ReminderSettings.tsx`, `pwa/worker.js` (push and click handlers), `src/components/Account.tsx` (sign-out) |
| Tests | `supabase/tests/*.test.ts`, `server/push.test.mjs`, `server/worker.test.mjs`, `src/state/push.test.ts` |

## A. Already implemented locally

Run `npm test`. It covers:

- recurrence (checked against the app's own calendar rules), DST and time zones;
- quiet hours;
- encryption: a full decrypt round trip, plus the VAPID signature;
- RLS and permissions in real PostgreSQL;
- subscription lifecycle and duplicate prevention;
- retries, crash recovery and test notifications;
- the service worker's push and click handlers.

Push services are mocked; no test sends a real notification.

Not runnable here: the Edge Function entry files run on Deno, which is not installed locally. They are type-checked against supabase-js, and all their logic is in `_shared/`, which the tests run.

## B. Supabase Dashboard

1. **Apply the migration.** Run `supabase db push`, or paste `supabase/migrations/20261202000100_push_reminders.sql` into the SQL Editor once. Then check under Table Editor that the four `push_*` tables show "RLS enabled".
2. **Enable extensions.** Under Database → Extensions, turn on `pg_cron` and `pg_net`. `supabase/setup/push-cron.sql` also tries to enable them.
3. **Check Vault.** Under Database → Vault, confirm Vault is available. It is used in step D3.

## C. Secrets and environment variables

Generate keys once per environment:

```sh
node scripts/generate-vapid-keys.mjs                                   # prints the VAPID public and private keys
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # PUSH_CRON_SECRET
```

| Where | Name | Value |
|---|---|---|
| `.env.local` and the hosting provider's build env | `VITE_VAPID_PUBLIC_KEY` | public key (safe to expose) |
| Edge Function secret | `VAPID_PUBLIC_KEY` | the same public key |
| Edge Function secret | `VAPID_PRIVATE_KEY` | private key, **never** in a `VITE_` variable or in git |
| Edge Function secret | `VAPID_SUBJECT` | `mailto:` address push services can contact about problems |
| Edge Function secret | `PUSH_CRON_SECRET` | random value; also stored in Vault in step D3 |
| Edge Function secret | `APP_ORIGINS` | comma-separated app origins allowed to call `push-test`, for example `https://ijabah.example,http://127.0.0.1:4173` |
| Provided by Supabase | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | normally injected automatically; confirm under Edge Functions → Secrets |

```sh
supabase secrets set VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=mailto:… PUSH_CRON_SECRET=… APP_ORIGINS=…
```

Changing the VAPID keys later disconnects every device until it re-enables notifications.

## D. Deploy the functions and enable Cron

1. `supabase link --project-ref <PROJECT_REF>`
2. Deploy both functions:
   ```sh
   supabase functions deploy push-dispatch --no-verify-jwt   # authenticated by PUSH_CRON_SECRET instead
   supabase functions deploy push-test                       # requires a signed-in user's token
   ```
3. Open `supabase/setup/push-cron.sql` in the SQL Editor and replace `<PROJECT_REF>` and `<PUSH_CRON_SECRET>` there; don't commit them. Run it.
4. Check that Cron is running:
   - `select status, return_message from cron.job_run_details order by start_time desc limit 5;`
   - `select status_code, content from net._http_response order by created desc limit 5;`

   Expect HTTP 200 and a summary such as `{"planned":0,...}`. A 401 means the secret in Vault does not match the function secret.
5. Rebuild and deploy the frontend with `VITE_VAPID_PUBLIC_KEY` set. Push requires HTTPS, and `sw.js` must be served from the site root.

To stop all reminders immediately, run `select cron.unschedule('ijabah-push-dispatch');`.

## E. Manual verification on devices

Do this with a test account. Reminders count as working in production only after this section passes on a real device.

**Desktop Chrome (or Edge or Firefox)**
1. Sign in and open Calendar. Click **Enable notifications on this device** and allow when asked. The panel shows "Notifications are on".
2. Click **Send a test notification**. The test notification appears.
3. Schedule a du’a for 2–3 minutes from now. Close every Ijabah tab. The notification arrives within about a minute of the time. Click it: Ijabah opens on that date.
4. Pause the schedule. At its next time, nothing arrives.
5. Set quiet hours around the next scheduled time. Nothing arrives, and `push_deliveries.status` is `suppressed`.
6. With previews off, the text is generic. With previews on and a personal du’a scheduled, its title appears.
7. Block notifications in site settings and reload. The panel explains how to re-allow them.
8. Sign out, then wait for the next scheduled time. Nothing arrives on this browser.

**Android (Chrome)**
1. Open the HTTPS site, optionally install it to the Home Screen, sign in and enable notifications.
2. Send a test. Then schedule a reminder, swipe the app or browser away, and lock the phone. It arrives.
3. Tapping the notification opens the right calendar date.
4. Battery saver can delay delivery; note the delay if any.

**iPhone or iPad (iOS/iPadOS 16.4 or later)**
1. In a Safari tab, open Calendar while signed in. The panel shows the Home Screen instructions, and no prompt appears.
2. Tap Share → Add to Home Screen, then open Ijabah from the icon and sign in. Sessions are separate from Safari.
3. Enable notifications and allow them. Send a test.
4. Schedule a reminder, close the app and lock the phone. It arrives on the lock screen, and tapping it opens the app on that date.
5. Check Settings → Notifications → Ijabah to confirm it is listed.

After each device, check the server-side record:

```sql
select d.status, d.attempts, d.last_error, a.outcome, a.http_status
from push_deliveries d left join push_delivery_attempts a on a.delivery_id = d.id
order by d.created_at desc limit 20;
```

## Known limits

- Reminders use the schedules saved to the account. Guest schedules and unsynced edits are not sent.
- One time zone per account. "Use this device's time zone" in the panel switches it.
- An old service worker (from before this release) may stay active until all Ijabah tabs close. Until then, Chrome can show a generic "updated in the background" message for a push.
- Each run reads every subscribed account's organizer. That is fine for a small user base. With thousands of accounts, precompute each schedule's next occurrence instead.
- When a browser rotates its subscription, the change is picked up the next time the user opens the Calendar page.
