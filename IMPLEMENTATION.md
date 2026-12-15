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
