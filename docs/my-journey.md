# My Journey (رحلتي)

A private page at `/journey` where people can choose to record the moments they made du'a, see a gentle calendar of them, and keep private reflections. Nothing is inferred: a moment exists only because the person pressed a button.

## Files

| Part | File |
| --- | --- |
| Pure logic (streaks, days, operations, guest migration) | `src/state/journey.ts` |
| Supabase reads/writes | `src/state/journeyRepository.ts` |
| React hook (guest storage, offline outbox, sync) | `src/state/useJourney.ts` |
| Page and styles | `src/components/JourneyPage.tsx`, `src/components/journey.css` |
| Database | `supabase/migrations/20261203000100_journey.sql` |
| Tests | `src/state/journey.test.ts`, `server/journey.test.mjs` (real PostgreSQL via PGlite) |

## How it stores data

- **Guests:** `localStorage` key `ijabah.journey.v1:guest`. Never uploaded unless the person signs in and presses "Move them to my account".
- **Signed in:** three tables, all with Row Level Security so each person can only reach their own rows, and `on delete cascade` from `auth.users`, so deleting the account deletes the journey.
  - `journey_moments`: one row per recorded moment (`id` made in the browser, `local_day`, `recorded_at` in UTC, `time_zone`).
  - `journey_reflections`: private notes, 1 to 2000 characters.
  - `journey_preferences`: `tracking_enabled`, `hide_streaks`.
- Changes are first written to an outbox in `localStorage` (`ijabah.journey-outbox.v1:account:<id>`) and then sent in order, so a dropped connection loses nothing. Every operation is idempotent, so retrying is safe.

Streaks are never stored. They are recalculated from `local_day` values using calendar-day arithmetic, so daylight-saving changes cannot skip or repeat a day.

## Deploying (WSL)

The migration has been tested locally against PGlite only. It is **not deployed** until you run one of the options below and check the result.

```bash
cd "/mnt/c/Users/<you>/OneDrive/Documents/ChatGPT/One Dua Away/ijabah"
npm test && npm run build

# Option A: Supabase CLI
npx supabase login
npx supabase link --project-ref <PROJECT_REF>
npx supabase db push        # applies 20261203000100_journey.sql
```

Option B: open the Supabase dashboard, then SQL Editor. Paste the whole of `supabase/migrations/20261203000100_journey.sql`, run it once, and don't run it a second time.

Check the result: in Table Editor, `journey_moments`, `journey_reflections` and `journey_preferences` should each show "RLS enabled". Then sign in on the deployed app, record a moment, and confirm one row appears in `journey_moments`.

Deploy the front end the way you usually do. The service worker allowlist (`pwa/worker.js`) already includes `/journey` and `/discover/azkar`.
