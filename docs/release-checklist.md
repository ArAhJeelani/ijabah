# Personal release checklist

Status checked on 2026-12-03 with read-only requests to the live Supabase project (publishable key only):

| Piece | Live? |
| --- | --- |
| `organizers` table (My Du'as sync) | Yes (anonymous reads correctly refused) |
| `journey_moments`, `journey_reflections`, `journey_preferences` | **No**: "Could not find the table" |
| `push_subscriptions`, `push_preferences`, `push_deliveries`, `push_delivery_attempts` | **No** |
| Edge Functions `push-dispatch`, `push-test` | **No** (HTTP 404) |
| `VITE_VAPID_PUBLIC_KEY` in `.env.local` | **Missing** |
| City prayer-time API (`/api/*`) | Only in `vite dev` and `vite preview`; **not deployed** |

To repeat the check:

```bash
set -a; . ./.env.local; set +a
for t in organizers journey_moments push_subscriptions; do
  printf "%s: " $t; curl -s "$VITE_SUPABASE_URL/rest/v1/$t?select=*&limit=0" -H "apikey: $VITE_SUPABASE_PUBLISHABLE_KEY" | head -c 80; echo
done
```

`[]` or a `42501` permission error means the table exists. `PGRST205` means it does not.

## 1. Database migrations

Both pending migrations only create things (tables, functions, policies). They don't change or delete existing data. Apply them in filename order.

**Option A: Supabase CLI (applies only what's missing, in order)**
```bash
npx supabase login
npx supabase link --project-ref <PROJECT_REF>
npx supabase migration list      # shows which migrations the project already has
npx supabase db push             # applies 20261202000100_push_reminders.sql, then 20261203000100_journey.sql
```
`migration list` may show `20261124000100_organizers` as missing remotely if it was originally pasted into the SQL Editor. If so, mark it as applied first so it is not run twice: `npx supabase migration repair --status applied 20261124000100`.

**Option B: SQL Editor.** Paste each file once, in order: first `supabase/migrations/20261202000100_push_reminders.sql`, then `supabase/migrations/20261203000100_journey.sql`. Each is run once only; a second run fails with "already exists" and changes nothing.

**Check:** Table Editor shows the seven new tables with "RLS enabled". Run the curl check above again. Then sign in on the site, tap "I made du'a today", and confirm one row in `journey_moments`.

What the Journey migration creates:
- `journey_moments` (id from the browser, `local_day`, `recorded_at`, `time_zone`). A trigger checks the time zone, rejects future days and caps 50 per day. Policies: read, record, correct and delete own moments.
- `journey_reflections` (1 to 2000 characters). Policies: read, write, edit and delete own reflections.
- `journey_preferences` (`tracking_enabled`, `hide_streaks`). Policies: read, create, update and delete own settings.
- All three: `on delete cascade` from `auth.users`, no access for `anon`, and column-limited `insert`/`update` grants for `authenticated`.

Until it is applied, signed-in users see "Your journey couldn't be loaded" on Today and My Journey. Saving du'as, reminders and the rest of the app keep working (checked by `npm run browser-check`).

## 2. Notifications

Notifications cannot reach any device yet. Follow `docs/push-notifications.md` sections B to E: migration (step 1 above), VAPID keys, Edge Function secrets, `supabase functions deploy`, then `supabase/setup/push-cron.sql`. All of it fits within Supabase's free plan.

They count as working only after the real-device test in section E passes: schedule a reminder 3 minutes ahead, close every Ijabah tab, and see it arrive.

## 3. Front end

- [ ] Hosting build env has `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and `VITE_VAPID_PUBLIC_KEY`. They are compiled into the bundle, so set them before `npm run build`.
- [ ] Supabase → Authentication → URL Configuration: Site URL is your production URL, and `https://<your-domain>/auth/callback` is in Redirect URLs.
- [ ] `npm test && npm run build && npm run browser-check` all pass.
- [ ] HTTPS only: service workers and push need it.
- [ ] `sw.js` served from the site root with `Cache-Control: no-cache` (Vite preview does this; check your host).
- [ ] Every app route (for example `/today`) serves `index.html` (SPA fallback) on the host.
- [ ] **Prayer-time API:** either run `node server/index.mjs` somewhere and route `/api/*` to it, or accept that the city lookup shows "unavailable" (manual entry still works). Serving `dist/` alone does not include it.

No development URLs are hard-coded. The only `localhost` strings in the bundle are the Supabase client's local-development allowance (`src/state/supabase.ts`) and a supabase-js library default that the real URL overrides.

## 4. How updates reach people (service worker)

- Every build gets a new cache name (a hash of all precached files). The browser checks `sw.js` on each visit (`updateViaCache: "none"`).
- The new worker installs in the background but **waits**: it takes over only after every Ijabah tab and window is closed. Until then the old version keeps running, which avoids mixing files from two releases.
- So after a deploy, close Ijabah completely (all tabs, or the installed app window) and open it again. The old version's du'a catalog stays in use until you do.
- Du'a IDs the older version doesn't know are kept and hidden, never deleted, so switching versions loses nothing.

Fixed in this release: offline, the app opened to a blank page when the host sends `Vary: Origin` (Vite preview does). The worker now ignores `Vary` for its content-hashed files (`pwa/worker.js`, test in `server/worker.test.mjs`).

## 5. Installing Ijabah

**Windows (Chrome or Edge):** open the site over HTTPS, then click the install icon at the right end of the address bar (a monitor with a down arrow), or open the ⋮ menu and choose Cast, save and share → Install page as app. Ijabah gets its own window and a Start menu entry. Chrome reported no installability problems for the production build.

**iPhone (Safari, iOS 16.4 or later):** open the site in Safari, tap Share, then Add to Home Screen, then Add. Open Ijabah from the home-screen icon, not from Safari. That is where notifications work on iOS, after you allow them inside the app. Data in the installed app is separate from Safari's, so sign in again there.
