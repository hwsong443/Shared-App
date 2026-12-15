# Meal Planner

A private, installable web app for a two-person household: plan lunch and dinner for any date,
shop together from one daily list, and cook from the same shared recipes — even when one phone
loses signal. Built with React, strict TypeScript, Vite and the Firebase modular SDK
(Authentication, Cloud Firestore, Hosting) for the free Spark plan. No AI service at runtime.

> The working name is set by `VITE_APP_NAME` (default “Meal Planner”), so it is easy to rename.

## Contents

- [Status](#status)
- [Prerequisites (macOS)](#prerequisites-macos)
- [First local run](#first-local-run)
- [Commands](#commands)
- [Trying the two-person demo and offline behaviour](#trying-the-two-person-demo-and-offline-behaviour)
- [Tests and where results go](#tests-and-where-results-go)
- [Troubleshooting](#troubleshooting)
- [How it works](#how-it-works)
- [Owner setup for your private household](#owner-setup-for-your-private-household)
- [Real-iPhone checklist](#real-iphone-checklist)
- [Recovery, rollback and changing a UID](#recovery-rollback-and-changing-a-uid)

## Status

| Area | Implemented | Verified locally | Needs owner setup | Needs real-device check |
| --- | --- | --- | --- | --- |
| Shopping engine, dates, units, backup format, quota levels | ✅ | ✅ unit tests | — | — |
| Responsive layouts at the five Duo/16 Pro sizes | ✅ | ✅ screenshots (see note) | — | ✅ folding/rotation |
| Security rules (two-UID allowlist, change tokens, validation) | ✅ | ⏳ `npm run test:local` | ✅ allowlist doc | — |
| Live sync, offline edits, conflicts, undo, Recently Deleted | ✅ | ⏳ `npm run test:local` | — | ✅ offline relaunch |
| Backup / restore (resumable) | ✅ | ✅ unit · ⏳ browser | — | ✅ Files app |
| PWA install, update prompt | ✅ | ⏳ `npm run test:local` | — | ✅ Home Screen |
| Hosting deploy workflow, usage reporter | ✅ (off by default) | ✅ fixture tests | ✅ | — |

⏳ = written and ready, but must be run on a machine where the Firestore emulator can download
(see “Verification notes” in `IMPLEMENTATION.md`).

## Prerequisites (macOS)

Nothing is installed system-wide for you. You need:

- **Node.js 22 LTS** (22.12 or newer). Check with `node -v`. If needed: `brew install node@22`
  (then follow Homebrew’s PATH hint), or use [nvm](https://github.com/nvm-sh/nvm) — `nvm use` reads `.nvmrc`.
- **A Java JDK, version 21 recommended**, for the Firestore emulator. Check with `java -version`.
  If needed: `brew install --cask temurin@21`.
- An internet connection the first time, so the Firebase CLI can download the emulators (cached afterwards).

You do **not** need a Firebase account to run the demo.

## First local run

```bash
npm ci
npm run dev:local
```

`dev:local` starts the Authentication and Firestore emulators (project `demo-meal-planner`), waits
until they are ready, seeds synthetic demo data the first time, then starts Vite with live reload at
**http://localhost:5173**. The Emulator UI is at http://127.0.0.1:4000. Press **Ctrl+C** to stop
everything; demo data is saved in `.local/emulator-data/` and reused next time.

**Demo logins** (synthetic, emulator-only):

| Account | Email | Password |
| --- | --- | --- |
| Alex | `alex@example.com` | `demo-pass-2026` |
| Sam | `sam@example.com` | `demo-pass-2026` |
| Not authorised (for testing denial) | `outsider@example.com` | `demo-pass-2026` |

The demo can never reach a real project: it uses a `demo-` project ID, connects both SDKs to the
emulators explicitly before use, shows an error if they are not running, and keeps its local
storage and service-worker cache separate from a release build.

## Commands

| Command | What it does |
| --- | --- |
| `npm ci` | Installs the exact locked dependencies. |
| `npm run dev:local` | Emulators + demo seed + Vite dev server with live reload (http://localhost:5173). |
| `npm run preview:local` | Emulators + demo seed + **built, installable PWA** at http://localhost:4173. Use this for offline testing. |
| `npm run check` | Lint, strict type checks and unit tests. |
| `npm run test:local` | Starts **isolated** emulators (separate ports and project), then runs rules and browser tests (Chromium + WebKit). No dev server needed. |
| `npm run test:scale` | Ten-year workload against disposable local emulator data; writes `.local/scale-report.json`. |
| `npm run build` | Release build into `dist/`. Fails clearly if the public web config is missing or is a demo config. **Never deploys.** |
| `npm run demo:reset` | Deletes saved demo emulator data after you type `RESET` (demo only). |

Install browsers for the tests once: `npx playwright install chromium webkit`.

## Trying the two-person demo and offline behaviour

1. Run `npm run preview:local` and open http://localhost:4173 in **two separate browser profiles**
   (for example Chrome and Safari, or a normal and a private window).
2. Sign in as Alex in one and Sam in the other. Tick an item in **Shop** on one — it updates on the
   other without refreshing.
3. Offline: in Chrome DevTools › Network choose **Offline** (or turn off Wi-Fi). The status chip
   changes to **Offline**; edits still apply at once and show **Offline - N pending**. Reload — the
   app shell comes from the service worker and your data from the per-user offline cache. Reconnect
   and the chip returns to **Synced**.
4. Conflict: take one window offline, change a meal slot, then change the same slot in the other
   window. On reconnecting, the offline change is rejected by the rules (never silently overwriting
   newer work) and appears under **Settings › Changes needing review** with options to keep the
   current version, reapply, or (for recipes) save a copy.
5. A day the phone has never loaded shows **Not available offline**, never an empty day.

## Tests and where results go

| What | Command | Output |
| --- | --- | --- |
| Unit (domain, backup format, usage reporter) | `npm run check` | terminal |
| Rules (third user, invalid writes, immutable versions, allowlist protection, read-only usage) | `npm run test:local` | terminal |
| Browser flows (two independent signed-in contexts, offline/reconnect, conflicts, privacy, backup round trip, SW update) | `npm run test:local` | `playwright-report/` (open `index.html`), traces in `test-results/` |
| Screenshots at all sizes (Today, Recipes, detail, editor tabs, Plan, picker, Shop) | `npm run test:local` | `screenshots/<browser>/` |
| Ten-year scale | `npm run test:scale` | `.local/scale-report.json` |

All of these folders are git-ignored. Screenshot tests freeze the date at **Tuesday 15 December 2026**
in the household zone; real use follows the clock. Desktop WebKit does not prove iPhone behaviour —
see the [real-iPhone checklist](#real-iphone-checklist).

## Troubleshooting

- **“Java was not found” / emulator won’t start** — install a JDK (see prerequisites) and check `java -version`.
- **Port already in use** — something else is using 5173, 4173, 9099, 8080 or 4000. Stop the other
  process (`lsof -i :8080`) and retry. Tests use 9199/8180, so they can run beside `dev:local`.
- **“Local emulators not running” in the browser** — start `npm run dev:local` (or `preview:local`).
- **Stale demo after code changes** — `npm run demo:reset`, then clear site data for localhost in the browser.
- **Old app version keeps loading** — the app offers **Update** when a new build is ready; it waits
  until edits are saved and changes have synced.
- **Release build fails with “Release configuration problem”** — see [release configuration](#4-release-configuration).

## How it works

**Data model** (all under the fixed household `households/shared`):

| Path | Purpose |
| --- | --- |
| `recipes/{id}` | Library head: current version pointer, compact list/search fields, soft-delete state, change token. |
| `recipeVersions/{id}` | Immutable recipe content (servings, minutes, ingredient rows, ordered method). Stored once. |
| `favourites/{recipeId}` | Shared heart, independent of text edits. |
| `meals/{date}_{slot}` | One lunch and one dinner per date: recipe, **pinned** version, servings, change token. Cleared slots stay as tombstones. |
| `shopItems/{date}~{key}` | Sparse per-day state for generated rows: purchased quantity, adjustment, exclusion. |
| `shopExtras/{id}` | Manually added rows with their own purchase state. |
| `status/usage` | Read-only usage summary from the optional trusted reporter. |
| `/private/household` | **Owner-only** allowlist `{ members: [uidA, uidB] }`. No client can read or write it. |

Key choices: a recipe never has a meal type (only a dated slot does); shopping is always per date,
derived on each phone by the same pure engine using exact rational arithmetic; only the user’s
changes are stored. Every recipe-head and meal write carries a new `changeId` and the
`baseChangeId` it was based on, and the rules reject stale writes — including offline writes
replayed later — so newer work is never overwritten automatically. Version and head are written
in one atomic batch, as are both halves of a move. Shopping rows are written as explicit desired
values on independent documents, so simultaneous ticks cannot double a purchase.

Sync status comes from snapshot metadata (`fromCache`, `hasPendingWrites`) plus actual write
acknowledgements and errors. A small per-user journal remembers unconfirmed writes so that
pending counts and recovery drafts survive reloads; it never resends writes itself (the SDK owns
the queue).

## Owner setup for your private household

Do these yourself, with your own Google account. Nothing here is automated, and nothing in this
repository contains real identities or credentials.

### 1. Create the project

1. In the [Firebase console](https://console.firebase.google.com/) create a project. Keep it on the
   **Spark** (no-cost) plan. Google Analytics is not needed.
2. **Build › Firestore Database › Create database**, Standard edition, **production mode**. Pick a
   region near you that you won’t need to change (for the UK, `europe-west2` London). The location
   is permanent. Only the first database is free.
3. **Project settings › Your apps › Web app**: register a web app. Copy the config values for step 4.
   Do not enable Firebase Hosting setup prompts that create files; this repo already has `firebase.json`.

### 2. Sign-in and exactly two accounts

1. **Build › Authentication › Sign-in method**: enable **Email/Password** only.
2. **Authentication › Users › Add user**: create one account for each of you with strong passwords.
   Note both **User UIDs**.
3. **Authentication › Settings › User actions**: turn **off** “Enable create (sign-up)” and
   “Enable delete”, so end users can’t create or delete accounts with the API even though the app
   has no sign-up screen. Firebase then rejects those calls with `auth/admin-restricted-operation`.
4. Optionally restrict **Authorised domains** to your Hosting domains and `localhost`.

These are the two app users. They are **not** Firebase project administrators; don’t add them as project members.

### 3. Allowlist, household and rules

1. **Deploy the rules and indexes first**, before any live site exists, from your Mac:
   ```bash
   npx firebase login
   npx firebase deploy --only firestore:rules,firestore:indexes --project YOUR_PROJECT_ID
   ```
   Review `firestore.rules` before you do. Never deploy emulator settings or test users.
2. In **Firestore › Data** (console access bypasses rules), create:
   - collection `private`, document `household`, field `members` (array) with exactly your two UIDs as strings;
   - collection `households`, document `shared`, fields `name` (string), `timeZone` (string, e.g. `Europe/London`) and `schemaVersion` (number `1`).
   The rules deny everything if `members` is missing, has fewer or more than two entries, duplicates, or empty strings.

### 4. Release configuration

```bash
cp .env.example .env.production.local   # ignored by Git
# fill in VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID
npm run build
```

The Firebase web config identifies your project; it is not a secret and grants no access. Access is
enforced by Authentication plus the rules.

### 5. Hosting

First deploy by hand after reviewing the build:

```bash
npx firebase deploy --only hosting --project YOUR_PROJECT_ID
```

Optional automatic deploys after approved merges to `main` (`.github/workflows/deploy.yml`), which
is **off** until you enable it:

1. In Google Cloud, create a Workload Identity Pool + GitHub provider restricted to your repository,
   and a service account with only **Firebase Hosting Admin** (`roles/firebasehosting.admin`). No
   JSON keys.
2. In GitHub › Settings › Environments, create **production** with yourself as required reviewer.
3. Add repository **variables** (not secrets — none are needed): `DEPLOY_ENABLED=true`,
   `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`, and the four `VITE_FIREBASE_*` values.
4. Protect `main` (require PR review and the CI checks). The workflow never deploys from pull requests
   and never touches rules.

### 6. Usage monitoring (optional)

The app always shows this phone’s own estimates, pending changes and local storage. For
project-wide numbers, `.github/workflows/usage-reporter.yml` can publish one sanitised summary to
`households/shared/status/usage` every three hours. It is **off** until you:

1. Check that the Cloud Monitoring metrics (`document/read_ops_count`, `write_ops_count`,
   `delete_ops_count`, `storage/data_and_index_storage_bytes`) are reported for your project and
   plan, and that the Monitoring API usage stays within its free allotment.
2. Create a separate service account with `roles/monitoring.viewer` and `roles/datastore.user`,
   bound to the same Workload Identity provider; set variables `GCP_USAGE_SERVICE_ACCOUNT` and
   `USAGE_REPORTER_ENABLED=true`.

Each run costs one Firestore write. Metrics lag and can differ from billing; outbound transfer isn’t
reported. Also set up **budget alerts** in Google Cloud Billing and check
**Firebase console › Usage and billing** occasionally. Free quotas (verify before relying on them):
1 GiB stored, 50,000 reads, 20,000 writes and 20,000 deletes a day (resetting at midnight Pacific),
10 GiB outbound a month. Hosting has its own limits.

### 7. Install on both phones

In Safari open your Hosting URL, sign in once while online (tick “Keep me signed in… on this trusted
phone”), then **Share › Add to Home Screen**. Open it once more online so recent days are saved for
offline use.

## Real-iPhone checklist

Desktop WebKit and DevTools device modes don’t prove these. On each phone:

- [ ] Add to Home Screen; launches full screen with the correct icon and name; no Safari bars.
- [ ] Fold/unfold the Duo and rotate both phones on every tab; layout reflows without losing the
      selected date, open recipe, search text or a half-edited recipe.
- [ ] Keyboard: editing a recipe name, quantity and method step never hides **Save**; no page jump.
- [ ] Safe areas: nothing under the camera, status bar or home indicator in both orientations.
- [ ] Airplane mode: relaunch from the Home Screen, view recipes, change a meal, tick items.
      Status shows **Offline - N pending**. Turn airplane mode off and confirm **Synced** and the
      other phone matches (no duplicates).
- [ ] Larger Text (Settings › Display & Brightness › Text Size) stays legible.
- [ ] Sign out shows a warning if changes are pending, then returns to sign-in with no household data visible.

iOS does not run web apps in the background: changes sync when the app is next opened online.

## Recovery, rollback and changing a UID

- **Undo** appears after removing a meal, a shopping row or deleting a recipe.
- **Recently Deleted** (Settings) restores recipes with their identity and all versions; planned meals keep working meanwhile.
- **Backup & Restore** (Settings) downloads a versioned JSON file you can save to Files. Keep it
  private — it contains your plans. Restoring only adds missing records and reports conflicts;
  importing the same file twice changes nothing. Large imports pause near the daily quota and can be
  resumed later. The offline cache on a phone is **not** a backup.
- **Rolling back Hosting** (Hosting › Release history › Roll back) only changes the website. It does
  not restore data; use a backup for that.
- **Changing a UID** (e.g. a new account): create the new user, edit `private/household.members` to
  replace the old UID (still exactly two), then disable or delete the old user. A phone that is
  offline keeps its cached data until it reconnects; remote revocation can’t take effect on a
  disconnected phone.
