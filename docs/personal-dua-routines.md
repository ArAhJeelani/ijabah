# Personal du’a routines

Open **Calendar**, then choose **Routines**. Select published du’as with the same hybrid search used in Discover, or switch to your personal library. Use the move buttons to set the sequence, preview it, and save. When you have several routines, you can also move a routine up or down in the navigation list. Add a reminder from the routine or choose it when scheduling from **Dates**. A routine can have several reminder times and shares one IANA timezone across them.

## Architecture audit

| Existing system | What Phase 10 reuses |
| --- | --- |
| My Du’as and its organizer | The same React collection provider, guest storage key, backup format, private Supabase document, and explicit offer to import the browser organizer into an empty account. |
| Du’a search and reading | Search stays scoped to the published catalog. Personal prayers are searched locally by title and wording. The existing reader supplies Arabic, English, source links, and swipe and keyboard navigation. |
| Organizer account sync | The database revision and mutation-ID protocol still arbitrate concurrent writes. Account-scoped browser checkpoints now preserve the last confirmed revision, pending write, and latest local draft across refreshes. |
| Calendar and push scheduling | Routine reminders use the existing scheduler UI, recurrence rules, delivery queue, subscription system, and DST conversion. Routine occurrences use the routine timezone and project into the device calendar. |
| My Journey and Today | Today shows upcoming and paused reading progress. Journey reuses its calendar-day streak calculation and displays explicitly recorded routine sessions alongside the existing du’a moments. |
| Navigation and PWA | Calendar hosts the lazy-loaded Routines view and its artwork. Reminder links open the corresponding routine in Calendar, including from an installed app. |

Before this work, account organizer drafts lived in memory, the reader’s position ended with its dialog, and push planning used the account preference timezone for every reminder. There is no account-deletion screen in the current app. Supabase account deletion already cascades to the organizer row, which now contains the routine definitions and completion history.

## Read the implementation

1. **The data.** [`src/data/organizer.ts`](../src/data/organizer.ts) adds a routine, an in-progress session, and a completion event. They live in one `routineState` extension of the organizer document. Collection membership, prayer text, and du’a moments remain in their existing sections. A routine’s reminder targets are stored inside the extension so an older reader can still parse regular schedules.
2. **Stable IDs and order.** A routine has a UUID and an array of du’a IDs. Moving a step changes its position in the array. Editing the title keeps the routine ID, so reminders and history still point to the same routine. Duplicating creates a fresh ID and copies the sequence, timezone, and settings. The original keeps its reminders and history. Unknown du’a IDs stay in the sequence and appear as unavailable steps until the catalog can resolve them.
3. **A small state machine.** [`src/state/routines.ts`](../src/state/routines.ts) processes session actions. A session can be `reading`, `paused`, or `ready` to record. It snapshots the ordered IDs when it starts so editing the routine cannot reshuffle a reader’s current session. Progress and step index are saved with the organizer. Finishing the reader opens a confirmation step. Only **Record completion** creates an event. It uses the session ID, so retrying the same session cannot create a second event.
4. **Scheduling and timezones.** A reminder has a first date, a local wall-clock time, and a recurrence rule. One-time, daily, weekly, selected-weekday, and monthly options reuse the existing calendar. Local `02:30` on Toronto’s spring DST jump runs at `03:30`. On a repeated fall-back hour, the first occurrence is used. The dispatcher deduplicates two overlapping reminders for the same routine and instant. Dispatch and calendar conversion use the same timezone functions.
5. **Offline synchronization.** [`src/state/cloudCheckpoint.ts`](../src/state/cloudCheckpoint.ts) stores the account snapshot and any queued write under the signed-in owner’s browser key. It saves the write ID before sending and retries that ID after a lost response. The server only accepts an update against the current revision and mutation ID. A conflicting editor can export their draft before reloading the account copy. Guest data stays in the existing guest key. Import requires the owner’s explicit consent and is available for an empty organizer.
6. **React state.** [`src/state/Collection.tsx`](../src/state/Collection.tsx) is the shared source for routines, sessions, and completion events. The builder has a temporary form draft. Saving changes the organizer, so the routine detail, Calendar, Today, and My Journey all read the same record. The reader resolves IDs against the public and personal libraries while it displays a session.

Deleting a routine removes its future reminders and unfinished session after confirmation. Recorded completions still appear in My Journey. A routine’s completion day is recorded in its timezone. Today reports completions against the device’s current local day.

## Supabase and deployment

1. Apply [`20261208000100_preserve_organizer_routines.sql`](../supabase/migrations/20261208000100_preserve_organizer_routines.sql) before rolling out the web build. It extends the existing revision trigger so an older client saving its organizer cannot strip the routine extension. The organizer table and its owner-only RLS policies remain the storage boundary.
2. Redeploy the existing `push-dispatch` Edge Function using the updated shared reminder and dispatcher modules. Its payload contains a generic reminder and a same-origin routine URL. Existing subscriptions, preferences, and the cron schedule are reused.
3. Serve the new production build with the existing SPA fallback, including `/calendar/routines`, `/calendar/routines/<id>`, and the older `/routines` URLs that redirect into Calendar. Let the PWA finish updating before editing a routine-enabled guest organizer in an older cached build.
4. On a test account, create a routine reminder, enable push notifications in Calendar, and verify a real notification and its deep link on each supported device. Local verification used PGlite and mocked Supabase/Auth/push; live account sync and push delivery require this deployment check.

Account checkpoints use browser storage and require a valid signed-in session to reopen in the app. A remote account deletion cannot erase browser storage on other devices. Clear local site data there if a private account draft was retained. Browser storage limits can prevent an offline write, and the app reports a failed edit when it cannot persist the change.

## Change map

- Organizer models, state, and validation live in `src/data/organizer.ts`, `src/state/routines.ts`, `Collection.tsx`, `organizerStorage.ts`, and `cloudProtocol.ts`.
- Account sync uses `cloudCheckpoint.ts`, `useCloudOrganizer.ts`, `Account.tsx`, and `CloudOrganizerStatus.tsx`. `OrganizerBackupPanel.tsx` shows the new counts when reviewing a backup.
- The builder and reader use `RoutinesPage.tsx`, `routines.css`, and `DuaReader.tsx`. `App.tsx`, `TodayPage.tsx`, and `JourneyPage.tsx` integrate the route across the app. `src/styles/accessibility.css` hides the skip link until it receives focus.
- Reminder and offline routing changes are in `DuaCalendar.tsx`, `ScheduleDialog.tsx`, `ScheduleEntry.tsx`, `src/utils/schedules.ts`, `pwa/worker.js`, the organizer extension migration, and the shared Supabase `reminders.ts` and `dispatch.ts` modules.
- Regression checks are in `src/state/routines.test.ts`, `organizerBackup.test.ts`, `server/organizers.test.mjs`, `supabase/tests/dispatch.test.ts`, and `scripts/browser-check.mjs`. The measurement script is `scripts/benchmark-routines.mjs`.

## Measurements

Measured locally on Windows ARM64 with Node 26.13.1, a fixture with 25 routines, and 1,000 timed samples per operation. The checkpoint uses a memory-backed storage adapter in this benchmark. Browser tests separately exercise real browser storage.

| Operation | Median | p95 |
| --- | ---: | ---: |
| Create a routine in organizer state | 0.0015 ms | 0.0027 ms |
| Parse and validate the organizer | 0.1350 ms | 0.1847 ms |
| Advance a reading step | 0.0007 ms | 0.0008 ms |
| Encode and recover a pending account checkpoint | 0.2054 ms | 0.2746 ms |

Production JavaScript grew by 33,454 bytes raw and 10,617 bytes gzip against the pre-feature build. The entry chunk gained 20,531 bytes raw and 6,216 bytes gzip. The lazy Routines chunk is 15,096 bytes raw and 4,710 bytes gzip. The build retains Vite’s large entry-chunk warning. Focused unit coverage measured 98.45% of lines and 86.51% of branches in `routines.ts`, and 100% of lines and 65.63% of branches in `cloudCheckpoint.ts`.

In the Chromium run, saving a guest routine and opening its reminder dialog took 84 ms, a keyboard step took 36 ms, and a signed-in draft resumed syncing after reconnect in 50 ms. These timings include browser automation and a mock Supabase server. The reconnect sent one organizer `PATCH` for the queued draft.

The production build and TypeScript passed, along with 150 JavaScript tests and 20 Chromium checks. The browser run covers the routine builder and keyboard sorting, offline pause and resume, voluntary completion, duplication and deletion, guest import consent, durable signed-in drafts, and a stale-device conflict.

## Exercise

Add a test to [`src/state/routines.test.ts`](../src/state/routines.test.ts) that records two different sessions on the same day. Assert that `routineProgress()` reports two sessions, one active day, and a one-day streak. Then retry one session ID and check that the totals stay the same. Which IDs identify a routine and an individual completion?
