# Implementation checklist

Short, durable progress record. On resuming: read this, check `git status`/`git log`, continue from the first unchecked item.

## Status by phase
- [x] 1 Setup: Vite + React + strict TS, Firebase modular SDK, scripts, lint, Vitest, Playwright, emulator configs
- [x] 2 Design system + responsive shell (5 layouts from viewport size)
- [x] 3 Privacy: email/password, no sign-up, owner allowlist `private/household`, default-deny rules
- [x] 4 Data model + sync contract (change tokens, delta listeners, bounded ranges)
- [x] 5 Recipes + editor
- [x] 6 Today + Plan + picker
- [x] 7 Daily shopping engine (exact rationals)
- [x] 8 Offline/PWA/conflicts
- [x] 9 Undo, Recently Deleted, backup/restore
- [x] 10 Settings > Storage & Usage, quota levels, reporter
- [ ] 11 Verification (see "Verification" below)
- [ ] 12 CI, deploy workflow, README

## Key decisions
- Flat collections `shopItems/{date~key}` and `shopExtras/{id}` (with `dateKey` field) instead of
  `days/{date}/items` — enables bounded range queries for warm-up/backup without collection-group rules.
- Optimistic concurrency: every recipe-head and meal write carries `changeId` + `baseChangeId`;
  rules require `baseChangeId == resource.changeId`, so stale offline replays are rejected server-side.
- Local "journal" records unconfirmed writes (not a second queue) for pending counts, recovery drafts
  and post-reload conflict detection.
- Recipes/favourites sync by `updatedAt >= cursor - 5 min` after loading the cache.

## Verification
- Unit (`npm run check`): passing.
- Rules/e2e/scale need the Firestore emulator (Java). Not yet run in the build sandbox — see README.

## Next action
- Write Playwright e2e + screenshot specs, scale script, CI workflows, README.
