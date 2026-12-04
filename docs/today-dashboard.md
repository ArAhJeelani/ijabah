# Today (daily dashboard) and the personalization engine

`/today` is a daily dashboard: a greeting, today's featured du'a, today's reminders, a button to record a du'a moment, recent saved du'as and collections, a My Journey summary, a reminder about the Ummah, and links onward. It adds no new server tables, so it needs no migration.

## Files

| Part | File |
| --- | --- |
| Recommendation engine (pure, no React) | `src/state/personalization.ts` |
| Dashboard preferences (opt-in flag, featured history) | `src/state/todayPrefs.ts` |
| Page and styles | `src/components/TodayPage.tsx`, `src/components/today.css` |
| Developer diagnostics (`/today?diagnostics`) | `src/components/TodayDiagnostics.tsx` |
| Metrics script | `scripts/diagnostics.mjs` (`npm run diagnostics`) |
| Tests | `src/state/personalization.test.ts`, `src/state/today.test.ts` |

## Where the data comes from

The dashboard keeps no copy of anyone's du'as. It reads the existing sources of truth:

| Shown | Source | Stored |
| --- | --- | --- |
| Saved du'as, collections, schedules, followed profiles | `useCollection()` (the organizer) | localStorage for guests; Supabase `organizers` table when signed in |
| Journey summary and "I made du'a today" | `useJourney()` | localStorage for guests; Supabase `journey_*` tables when signed in |
| Recently read du'as (only if the person opts in) | `useReadingHistory()` | localStorage, per account |
| Featured history and the opt-in flag | `todayPrefs.ts` | localStorage only, key `ijabah.today.v1:guest` or `ijabah.today.v1:account:<id>` |

Saving, scheduling and reading the featured du'a use the same components as the rest of the app (`SaveDuaButton`, `ScheduleDialog`, `DuaReader`), so they follow the same sync rules. The save toggle is now the pure function `toggleSavedDua` in `organizerStorage.ts`, so it can be tested.

## How a du'a is chosen

1. **Eligible:** published du'as with Arabic text and a quran.com or sunnah.com link (`isFeatureEligible`). Personal du'as and composed prayers are never featured. Research candidates are not in the app bundle at all.
2. **Points:** base 1; +3 fits a followed profile; +2.5 scheduled later today; +2 saved, or +1.5 shares a theme with something saved; +1.5 a reminder for it is usually within 90 minutes of now; +1 relates to recent reading (opt-in only).
3. **Repeat avoidance:** du'as featured in the last 7 days go to the back of the line. If every du'a was featured recently, the one shown longest ago comes first.
4. **Ties:** sorted by a hash of `(today, id)`, which is stable all day and different tomorrow.
5. **Stable day:** once a du'a is featured on a day, it stays featured until the next day.

The page waits for a signed-in person's organizer to finish loading before choosing, so the pick doesn't change under them. If the organizer fails to load, the pick uses the library only and says so.

## Privacy

- No network request is made for personalization. The engine runs in the browser.
- `todayPrefs` stores only du'a IDs and dates, never prayer text. Guests and each account have separate keys.
- Reading history only influences suggestions after the person ticks the opt-in box.
- The diagnostics panel reads counts and timings, never content, and sends nothing.

## Offline and stale content

- Recording a moment offline goes into the Journey outbox and syncs later (see `docs/my-journey.md`).
- **Stale PWA after a deploy:** the service worker serves the cached `index.html` for app routes and never calls `skipWaiting()`. That keeps the shell and its lazy chunks from the same release while tabs are open, but it also means a new release only takes over after every Ijabah tab has been closed and reopened. Until then people see the previous catalog.
- **Versioned catalogs:** an older cached build may receive organizer data or featured history containing du'a IDs it doesn't know. They are kept but not shown (`resolveDuaIds`, and the engine skips unknown IDs), so nothing is lost when the newer build loads. A du'a featured earlier today that the cached build lacks is simply replaced by another pick.
- Withdrawn du'as: if a du'a is removed from the catalog, a newer build stops featuring it immediately, but a cached older build can still feature it until it updates.

## Measuring

```bash
npm run build
npm run diagnostics                 # bundle, precache, catalog, recommendation timing
npm run diagnostics -- --coverage   # plus test coverage
npm run diagnostics -- --save metrics-before.json
npm run diagnostics -- --compare metrics-before.json
npx vite preview                    # then open http://localhost:4173/today?diagnostics
```

The script reports sizes in KiB (1024 bytes); Vite's build output uses kB (1000 bytes), so the two differ slightly.

## Browser checks

`npm run browser-check` (after `npm run build`) drives your installed Chrome through the production build with Supabase mocked. Screenshots and `report.md` are written to `test-results/browser/` (git-ignored). See `docs/engineering-guide.md` for what each layer of tests proves and `docs/release-checklist.md` for deployment.
