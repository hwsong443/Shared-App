# Implementation checklist

Short, durable progress record. On resuming: read this, check `git status`/`git log`, continue from the first unchecked item.

## Status by phase
- [x] 1 Setup: Vite + React + strict TS, Firebase modular SDK, scripts, lint, Vitest, Playwright, emulator configs
- [x] 2 Design system + responsive shell (5 layouts from viewport size; nav bottom / left rail / right rail)
- [x] 3 Privacy: email/password, no sign-up, owner allowlist `private/household`, default-deny rules
- [x] 4 Data model + sync contract (change tokens, delta listeners, bounded ranges)
- [x] 5 Recipes + editor (tabs, reorder mode with up/down buttons, recovery draft, conflict dialog)
- [x] 6 Today + Plan + picker (week strip, month grid, slot menu: servings/replace/move/latest/remove)
- [x] 7 Daily shopping engine (exact rationals, kg/g + L/ml only, partial purchases, adjust/exclude/extras)
- [x] 8 Offline/PWA/conflicts (persistent cache on trusted devices, journal, update prompt)
- [x] 9 Undo, Recently Deleted, resumable backup/restore
- [x] 10 Settings > Storage & Usage, quota levels, opt-in reporter
- [x] 11 Verification (see below)
- [x] 12 CI, opt-in deploy + usage workflows, README

## Key decisions
- Flat `shopItems/{date~key}` and `shopExtras/{id}` (with `dateKey`) instead of `days/{date}/…`:
  bounded range queries for warm-up and backup without collection-group rules.
- Every recipe-head and meal write carries `changeId` + `baseChangeId`; rules require
  `baseChangeId == resource.changeId`, so stale offline replays are rejected server-side.
- Local per-user "journal" of unconfirmed writes (not a second queue) for pending counts, recovery
  drafts and post-reload conflict detection.
- Library/favourites sync with `updatedAt >= cursor - 5 min` after loading the cache.
- Sync badge shows Syncing until every active listener has had one server snapshot.

## Verification (run in the build sandbox, 15 Dec 2026)
- `npm run check`: lint, strict types, 56 unit tests — pass.
- Rules on the real Firestore emulator: 25/25 pass.
- Playwright on real emulators, Chromium: 23/23 pass (19 flows incl. two-context live sync,
  offline reload + reconnect convergence, stale slot conflict, stale recipe → save as copy,
  lost access, privacy/sign-out, backup round trip, SW update gating; 3 layout tests incl.
  13 viewport sizes with overflow checks, 44 px targets, live resize with dirty editor).
- WebKit: 22/22 passed on the owner’s Mac (15 Dec). Chromium there exposed a reload-within-milliseconds
  data-loss race, fixed by replaying journal entries that never reached the SDK queue (new test).
- Scale: see `.local/scale-report.json` after `npm run test:scale`.

## Open items
- Run `npm run test:local` on the Mac (adds WebKit).
- Real-iPhone checklist in README.

## Next action
- Owner review of branch `feature/meal-planner`; owner setup steps in README.

## Correctness, recovery and performance pass (request of 16 Dec, base 9f6e73e)

Environment: build sandbox (Linux, Node 22.23, JDK 21, Chrome for Testing 158 via `PW_CHROME_CHANNEL=chrome`;
WebKit not downloadable here). Owner's Mac runs WebKit. Changes left uncommitted in the owner's checkout.

| ID | Status | Evidence (test) | Outstanding |
| --- | --- | --- | --- |
| F01 | fixed (`actions.ts` writeCells/makeUndo/moveMeal, `SlotActions.tsx`) | `e2e/meals.spec.ts` "F01 …" (A/B, A/empty for absent, cleared and H; same-cell) | WebKit run on the Mac |
| F02 | fixed (undo expects the produced revision; one batch; one-shot Undo; refused toast with Review) | `e2e/meals.spec.ts` "F02 …" incl. double-tap and offline replay | WebKit |
| F03 | fixed (`data/cell.ts` useCellResolution; confirm bound to shown revision) | `e2e/meals.spec.ts` F01/F02 destination cases, "destination revision changed" | WebKit |
| F04 | fixed (move recovery records source+dest+revisions; Settings review; legacy not guessed) | `e2e/meals.spec.ts` "F04 move recovery records" | — |
| F05 | reproduced → fixed (sparse item patches; rules validate present fields) | `tests/rules` "F05 sparse first writes…"; `e2e/shopping.spec.ts` 4 reconnect-order cases + descriptive tick | Deploy rules with the app (owner) |
| F06 | fixed (`data/backup.ts`: server-only preview; per-chunk transaction re-read + reclassify; dependants of conflicting versions skipped and reported) | `e2e/backup.spec.ts` "F06 …" (fails with reclassification disabled: 5 added instead of 3) | — |
| F07 | fixed (single job guard incl. `navigator.locks`; offline disables confirm/resume; progress after confirmed commit; visible checkpoint failure) | `e2e/backup.spec.ts` "F06/F07 interruption…", "F07 double confirm / cancel / failed commit" | Storage-failure path not exercised by a test |
| F08 | fixed (`domain/exportJob.ts` manifest per job, explicit failures, validation before download, retire then clean-up, legacy restart, read budget) | `tests/unit/export-job.test.ts` (11 tests); `e2e/backup.spec.ts` "F08: … pauses at its read budget resumes …" (fails without the Resume fix); scale run: 84,384 records exported in 723 s with 4 resumes | — |
| F09 | reproduced (6 fetches) → fixed (keyed loads, statuses missing/unavailable/failed, bounded backoff, reconnect/Retry) | `e2e/versions.spec.ts` (2 tests) | — |
| F10 | fixed (per-day coverage counts from server-confirmed results; hydration + count required offline; warm-up ignores cache fallbacks; legacy knownDays ignored) | `e2e/coverage.spec.ts` (4 tests; eviction test fails without the count check); flows "uncached day offline" | Previously warmed days show unavailable offline until the next online visit (one-off after upgrade) |
| F11 | fixed (stale 'other' entries compared field-by-field with the server; 'uncertain' status kept for review; write order tracked per path) | `e2e/shopping.spec.ts` "F11 …" (2 tests, incl. sign-out scoping) | — |
| F12 | fixed (Picker selection keyed by id+version; confirmation bound to shown slot revision) | `e2e/meals.spec.ts` "F12 picker…" | — |
| F13 | reproduced → fixed (flush latest draft on leave/hide/unload; invalidate after save/discard; Back/swipe-back keeps a recoverable draft with "Return to draft") | `e2e/editor.spec.ts` (3 tests; Back test fails without the flush) | Real iOS swipe-back on the phones |
| F14 | fixed (`domain/shopping.ts` requirementDiff on exact values and texts) | `tests/unit/requirement-diff.test.ts` (6), `e2e/meals.spec.ts` "F14 …" | — |
| F15 | reproduced → fixed (rail layouts: one status; toast centred in the content column) | `e2e/screens.spec.ts` "F15 …" (4 tests; fail without the fix) | Real-device safe areas |
| F16 | fixed (`parseBackup` rejects duplicate favourites) | `tests/unit/backup.test.ts` two F16 cases | — |

Performance (Node 22 V8 microbenchmarks, `bench/domain.bench.test.ts`, 12 warm-up + 60 alternating batches, median ms/op):
search 365 heads 0.064 → 0.0087, 3,650 heads 0.66 → 0.085; shopping tick (20 rows) 0.048 → 0.014; calendar grid 0.072 → 0.0002.
Date hopping (100 days, `e2e/perf.spec.ts`, one run each): 6.5 s → 5.2 s; peak listeners 116 → 14; counted reads 239 → 68.
Scale (`npm run test:scale`, 10-year synthetic data, local emulator): cold load 5.4 s, warm reload 1.0 s, deep link to a historic day 0.9 s, in-app historic day 6.4 s, reconnect read delta 26, import scan resumed at 600 of 84,384.
Rejected: lazy-loading Settings (≈2 % of JS, everything is precached anyway); removing re2js (Firestore's own dependency).

Baselines (before changes): `.local/bench-baseline.json`, `.local/perf-baseline.json` (git-ignored).

## Pass 2 progress (base 90294d9)

| ID | Status | Evidence | Next action |
| --- | --- | --- | --- |
| B1 | harness fixed in Chromium; WebKit gate OPEN | `offlineReload()` in `e2e/helpers.ts`: waits for an activated worker with `/index.html` precached, then proves a fresh, worker-controlled, offline document; used by all offline reloads. WebKit can't be downloaded here or in the desktop VM | owner: `npx playwright test --project webkit --repeat-each 5 e2e/coverage.spec.ts e2e/shopping.spec.ts` |
| B2 | done (Chromium) | `src/data/coverage.ts` (slot mask / exact IDs, clean server results only), `store.ts`; `tests/unit/coverage.test.ts` (9); `e2e/coverage.spec.ts` (5, real IndexedDB eviction; item and meal cases fail under count-only logic) | WebKit |
| B3 | reproduced → fixed | 120 heads + 60 meals restore failed (rules `getAfter` access limit); `src/domain/restorePlan.ts` collection-aware chunks ≤18 rule accesses; `tests/unit/restore-plan.test.ts`; `e2e/restore-limits.spec.ts` (25; 120+60) | scale restore (B6) |
| B4 | reproduced (no guard) → fixed | `SlotActions.tsx` captures the reviewed cell at open; stale dialog replaces actions; `setMealReviewed`/`stillReviewed` in `actions.ts`; latest-version checks meal + head after the async load and at confirm; move uses the reviewed source; `e2e/meals.spec.ts` "B4 …" (7; 6 fail on the old SlotActions) | WebKit |
| B5 | fixed | demo-only `__mpRestoreDebug` (loaded/persisted checkpoint, first processed range) and `stopScanAt`/`stopWriteAt` barriers in `data/backup.ts`; `scripts/scale/progress.mjs` + `tests/unit/scale-progress.test.ts`; `e2e/restore-resume.spec.ts` (resume + negative controls); scale reconnect now checks P1/P2/emulator content | — |
| B6 | 1-year PASSED in full; 10-year gate OPEN | 1-year (`npm run test:scale -- --years 1`, exit 0): 8,865 records, restore into an empty household with preview (300), write (216) and commit-before-checkpoint interruptions, 0 mismatches, second import 0/0, both users see the plan (`.local/scale-report-1y-final.json`). 10-year: export of 84,486 records verified 0 mismatches against the source (757 s, 4 resumes, `.local/scale-report-10y-export.json`); restore preview interrupted at 2,100 and resumed exactly there (223 s); write phase stopped by me at 23,274/73,090 items when the emulator slowed to ~87 records/min (`.local/scale-report-10y-restore-partial.json`) | owner: `npm run test:scale -- --years 10 --restore-only .local/scale-backup-10y.json` (expect many hours on the emulator) |
| P1 | measured; change rejected | `e2e/perf-launch.spec.ts` (MP_PERF=1, 5 runs): fresh sign-in → usable 549–651 ms median, returning cold 442–470, warm reload 315–369, cached date switch ~48 ms (n=30). Deferring warm-up until settled: no win beyond noise → reverted | — |
| P2 | harness fixed, measured; 10-year in-app historic day 7.4 s, deep link (different week) 3.5 s, not traced | `e2e/perf.spec.ts` now measures tap → day usable per date (100 uncached days): median 72–74 ms, p95 112–127 ms; peak listeners 14, settled 2 | no change made |
| P3 | algorithmic only | bench from pass 1; no render profiling this pass | unmeasured |
| P4 | measured | coverage store at cap (1,200 entries): ~326 KB, stringify 0.65 ms (Node); unchanged values are no longer rewritten | — |
| P5 | measured | restore chunks limited by rules (18 accesses); 1-year write 8,847 records in ~56 s; 10-year emulator writes slowed to ~87/min past ~22k items; second-import scan (all present) 804 s for 8,865 records — emulator-bound, cause not traced | no change made |
