# How the Today dashboard works

A beginner's guide to the architecture, using code that is actually in the repository.

## 1. React state flow: where the dashboard's data comes from

The dashboard owns almost no data. It reads from existing sources of truth through hooks:

```
AuthProvider (src/state/Auth.tsx)                 who is signed in
 └─ CollectionProvider (src/state/Collection.tsx)  My Du'as: saved IDs, collections, schedules
     └─ TodayPage (src/components/TodayPage.tsx)
          ├─ useCollection()      read organizer + call c.toggle(), c.saveSchedule()
          ├─ useJourney(owner)    moments, streaks, record()
          ├─ useTodayPrefs(owner) opt-in flag + featured history (this page only)
          └─ useLocalMinute()     re-renders once a minute so "today" stays correct
```

Each person gets a fresh component tree. `TodayPage` gives `Today` a `key` built from the account ID:

```tsx
return <Today key={owner ?? "guest"} owner={owner} firstName={...} />;
```

When the key changes (sign out, or another account signs in), React throws away the old component and all its state. That is why the browser check "another account sees none of the first account's data" passes. `CollectionProvider` uses the same trick.

Data flows one way. The page reads `c.data`, the person presses Save, `SaveDuaButton` calls `c.toggle(id)`, which calls `set(s => toggleSavedDua(s, id, now))`. New `data` flows back down, and every component that reads it re-renders. The dashboard never keeps its own copy of saved du'as, so it can never disagree with My Du'as.

## 2. How a du'a is scored

`src/state/personalization.ts` is plain TypeScript with no React. Every rule adds points and records a reason:

```ts
if (context.saved.has(dua.id)) {
  reasons.push({ code: "saved", points: weights.saved, text: "Saved in My Du’as" });
}
```

The score is the sum of the points. Ranking sorts by score, then breaks ties with a hash:

```ts
return list.sort((a, b) =>
  b.score - a.score || tie.get(a.dua.id)! - tie.get(b.dua.id)! || a.dua.id.localeCompare(b.dua.id));
```

`tie` is `stableHash("2026-12-03:knowledge")`, a fixed number for that day and du'a. Tomorrow the date changes, so the order of equally scored du'as changes too, but within a day it never does. There is no `Math.random()` anywhere, so a test can assert the exact result.

Before scoring, `scoringContext` turns arrays into `Set`s once (`new Set(savedIds)`). Checking `saved.has(id)` is then constant time instead of scanning the array for every du'a. Measured: 0.09 ms for the real 55-du'a catalog and about 5 ms for 2,200 (`npm run diagnostics`).

## 3. Why rules instead of an LLM

- **Correct by construction.** The engine can only return items from the catalog. It cannot produce new Arabic, alter a hadith, or mis-cite a source, because it never writes text.
- **Explainable.** "Why this du'a?" lists the exact rules that fired.
- **Testable.** The same inputs always give the same output, so `personalization.test.ts` checks exact rankings.
- **Private and free.** It runs in the browser in under a millisecond. No request, no cost, and nothing personal leaves the device.

An LLM would make sense for open-ended language tasks. Choosing from 55 known items with a handful of signals isn't one.

## 4. How signing in changes personalization

| | Guest | Signed in |
| --- | --- | --- |
| Saved du'as, schedules, followed profiles | localStorage | Supabase `organizers` (syncs across devices) |
| Journey moments | localStorage | Supabase `journey_*` + outbox |
| Reading history, featured history, opt-in | localStorage `...:guest` | localStorage `...:account:<id>` (this device only) |

Signed-in people get suggestions from their synced data on any device. The page waits for the organizer to load (`organizerState !== "loading"`) before choosing, so the pick doesn't change half a second after the page opens.

## 5. Supabase vs localStorage

- **localStorage** is a small key/value store inside one browser on one device. It works offline and needs no account, but it is lost if the browser data is cleared and is invisible to your phone.
- **Supabase** is a PostgreSQL database on a server. It works across devices, and Row Level Security (`using ((select auth.uid()) = owner_id)`) makes sure each person reaches only their own rows. It needs a connection.

My Journey uses both: changes go to an **outbox** in localStorage first, then to Supabase. That's why the browser check "a moment waits in the outbox and syncs when the connection returns" passes.

## 6. Caching

Three caches are in play:

1. **Service worker cache** (`pwa/worker.js`). Every built file is downloaded at install time and served from the cache afterwards, which is why the app opens offline. Files have content hashes in their names (`index-Chr5M-dj.js`), so a new release has new names and the old cache is deleted when the new worker activates.
2. **HTTP cache** (`Cache-Control`). `sw.js` is `no-cache`, so the browser always checks for a new release.
3. **In-memory cache** (`server/cities.mjs`). Prayer times are kept for one hour, so a hundred visitors cause one AlAdhan request.

The bug fixed in this release shows why caching is subtle. Cache lookups normally respect the `Vary` header. The host sends `Vary: Origin`, and the main script is requested *with* an `Origin` header while it was cached *without* one. The lookup missed, and offline the app was blank. The fix is `cache.match(request, { ignoreVary: true })`, which is safe because a hashed file name always means the same content.

## 7. Memoization

`useMemo(fn, deps)` remembers `fn`'s result and recomputes only when a dependency changes (compared with `===`):

```tsx
const summary = useMemo(() => summarize(j.journey, today), [j.journey, today]);
```

It helps when the calculation is expensive or when its result is passed to something that compares by reference. It is useless if a dependency is a new object every render. That was happening with `recentlyRead`, which was `history.map(...)` and therefore a new array each time, so it is now memoized in `readingHistory.ts`. You can watch this in `/today?diagnostics`: "N renders, M ranking calculations".

Honest note: at 0.09 ms, the ranking would be fine even without memoization. It is used here mainly to keep the featured-history effect from firing repeatedly, and as a habit that matters for heavier work.

## 8. The testing strategy

| Layer | Command | What it proves |
| --- | --- | --- |
| Unit (pure logic) | `npm test` | Scoring, streaks, time zones, DST, parsing bad data, privacy rules |
| Database | `npm test` (`server/*.test.mjs` with PGlite) | Real PostgreSQL migrations, RLS, triggers |
| Service worker | `npm test` (`server/worker.test.mjs`) | Push handling and offline cache lookups, by running the real `worker.js` in a sandbox |
| Browser flows | `npm run browser-check` | Real Chrome against the production build: layout, keyboard, guest and signed-in flows, offline, sign-out isolation, missing migration |
| Metrics | `npm run diagnostics` | Bundle size, timing, coverage |

The browser check replaces Supabase with `scripts/browser/mockSupabase.mjs`, which imitates PostgREST and enforces owner-only access like RLS. It can't prove the *real* project is configured; only the steps in `docs/release-checklist.md` can.

A good test describes behaviour, not implementation. For example: "a du'a you just read is not boosted for being read".

## What you can honestly claim on a résumé

- Built a deterministic, explainable recommendation engine in TypeScript (0.09 ms median per ranking; covered by unit tests for scoring, tie-breaking, repeat avoidance and time zones).
- Designed an offline-first sync layer (localStorage outbox, idempotent operations, Supabase with Row Level Security), verified with PGlite database tests and Playwright browser tests.
- Found and fixed a service-worker cache bug (`Vary: Origin`) that blanked the PWA offline, with a regression test.
- 129 automated tests plus 13 end-to-end browser checks; 92% line coverage of the Node-tested modules.

Only claim "users", "production" or "notifications delivered" once they are true.

## Exercise: add a rule

Goal: give Forgiveness du'as +1 between 3 AM and 6 AM.

1. In `src/state/personalization.ts`, add `preDawn: 1,` to `weights`.
2. `scoreDua` doesn't know the time yet. Add `minuteOfDay: number` to `ScoringContext`, and set it in `scoringContext` (`minuteOfDay: input.minuteOfDay`).
3. In `scoreDua`, before the `return`:
   ```ts
   if (context.minuteOfDay >= 180 && context.minuteOfDay < 360 && themes.includes("Forgiveness")) {
     reasons.push({ code: "preDawn", points: weights.preDawn, text: "The quiet hours before dawn" });
   }
   ```
4. In `src/state/personalization.test.ts`, add a test: with `minuteOfDay: 4 * 60`, the Forgiveness du'a `"b"` scores `weights.base + weights.preDawn`; at `minuteOfDay: 12 * 60` it doesn't.
5. Run `npm test`. Then explain why the existing test "with no personal signals every du'a scores the base point" still passes. (Hint: what is its `minuteOfDay`?)
