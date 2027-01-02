# Web App Parity (phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the React client against the phase-1 API — every spec §5.3 feature — behind an on-device WebView spike gate, with the esbuild build pipeline + budget gate, router/shell/login, the IndexedDB + SSE data layer, all screens, and a parity pass.

**Architecture:** React 19 + react-dom (the only runtime dependencies) bundled by esbuild through `client/build.ts` (money's pattern, adapted: no web fonts, system font stack); a hand-rolled History-API router; per-collection stores `{ status, data, error, stale }` with an IndexedDB cache and SSE-driven revalidation; all pure logic in `shared/`, imported by both client and server. The phase-1 server serves `client/dist` as `STATIC_DIR` — one origin, no CORS.

**Tech Stack:** Node 24.22.1 exact pin (TypeScript type stripping, erasable syntax only), React 19 + react-dom, esbuild (devDep), `node:test` for all automated tests (no DOM framework), zero third-party runtime dependencies outside react/react-dom.

**Spec:** `docs/specs/2026-12-31-rm5k-rewrite.md` §5 (parity target), §7.3 (API contract), §8 (web client); master plan `docs/plans/2026-12-31-rm5k-rewrite.md` phase 2. The legacy app under `src/` is the functional spec of record for each screen — read it before building that screen.

**Owner decisions (2027-01-01, phase-2 kickoff — do not reopen):**

1. Login email matching is **case-insensitive**: the server lowercases the email for lookup (and the CLI stores new users lowercased); the client trims + lowercases the input before sending.
2. Bundle gate confirmed: **initial JS ≤ 60 KB gzip, CSS ≤ 8 KB gzip**; the budget script prints measured sizes on every build. **Amended by controller ruling 2027-01-01, ratified by the owner the same evening: initial JS budget 80 KB gzip (raised from 60 KB** — the measured React 19.3.1 floor alone is 69,117 B gzip, infeasible with the confirmed React 19 stack; two owner decisions conflicted and pinning React 18 was rejected as it would reopen the React 19 decision; spec §8.7 anticipates recalibration once real numbers exist**), CSS 8 KB gzip unchanged**; sizes are printed on every build so the gate can be tightened once real screens exist.
3. Session lifetime: the **1-year sliding cookie is kept** (as implemented in phase 1) — no change.
4. Spike vehicle: a **throwaway debug APK** (one Activity + WebView loading `http://localhost:8080` via `adb reverse`), built with money's already-downloaded local toolchain, living under `tmp/spike/` (gitignored) — **never committed, never distributed**. **Nord 2T only for now**; the Fairphone (/e/OS) run is deferred and the owner accepts the /e/OS-specific rework risk. Phase-6 manual checks on the Fairphone remain mandatory before cutover.
5. Execution: **subagent-driven development starts immediately**; the owner is needed only for Task 2.1 Part B (the on-device run).
6. **Bundle budget gate suspended (owner directive 2027-01-02, supersedes decision 2's enforcement)**: "Just remove the limit for now, get it done first. Then we will optimise later." The gate no longer blocks or fails the build; **size measurement and printing on every build stay**, because the numbers feed the later optimisation pass. The spec §2 anti-goal about a failing budget script is temporarily suspended with it (see spec §8.7).

**Calls made by the plan author (flagged for owner review in the phase summary):**

- Boot theme default when localStorage has no value: `prefers-color-scheme`.
- A dangling `recipeId` meal value (recipe deleted) renders as a muted non-link "(recipe deleted)" placeholder.
- Boundary trim policy: validators reject required strings that are empty after trimming (400); client forms trim before sending.
- Meal-plan POST/PATCH bodies carrying a `days` field are rejected (400) with a pointer to the `/days` endpoints — days are only ever written through the day endpoints.
- Scroll restoration is ported from `src/components/scroll-restoration/index.jsx` (code is spec of record); the owner confirms the behavior in the phase summary.
- The IndexedDB wrapper stays thin and is verified manually + by the spike; no `fake-indexeddb` devDep is added.
- `public/favicon.ico` is copied into `client/dist` and linked from `index.html`.
- Phase-2 decisions are recorded in a new durable `docs/architecture.md` (Task 2.8).

## Global Constraints

Every task implicitly includes these:

- Node pinned at exactly `24.22.1` via package.json `engines`; `.nvmrc` matches. Every node/npm/git-commit command runs under it: `export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24.22.1` in the same shell command (the pre-commit hook refuses commits under the wrong Node).
- TypeScript run directly by Node: erasable syntax only (no `enum`, `namespace`, parameter properties); relative imports carry the `.ts` extension (`.tsx` in client); type-only imports use `import type`; `tsc --noEmit` passes for root and client tsconfigs.
- Client runtime dependencies allowlist: `react`, `react-dom` only, test-enforced (`scripts/check-dependencies.ts`). Server workspaces stay zero-dep.
- **No DOM test framework.** Component logic is factored into pure functions tested with `node --test`; screens are verified through `docs/manual-test.md`. Client `node:test` tests may start real loopback HTTP stub servers (Node 24 has global `fetch`).
- CSP consequence: the built output contains **no inline script, no `<style>`, no style attributes** — the pre-paint boot script is a separate hashed file under `assets/`, loaded as a classic blocking script.
- Static-serving contract (`server/src/http/static.ts`): hashed files **directly under `assets/`** named `-[A-Z0-9]{8}.<ext>` get `public, max-age=31536000, immutable`; `index.html`, `sw.js`, `manifest.webmanifest` are `no-cache`; everything else `no-cache`. The build must emit exactly that shape (`entryNames: 'assets/[name]-[hash]'`).
- If-Match contract: the client sends the **recipe row's own `rev`** from GET (not the global rev); a stale edit → 412 must be surfaced, never silently overwritten.
- Every API request carries `X-RM5K-API-Client: 1`; every mutation carries `Content-Type: application/json` (the browser sends `Origin` automatically on same-origin non-GET fetches; cookies are same-origin by default).
- The legacy app (`src/`, vite, vitest, `npm run build`, `npm run test:legacy`) stays intact and building until phase 7 — phase 2 adds `client/` alongside; do not delete or modify legacy files. Baseline: `npm run build` OK; `test:legacy` 31 passed / 3 failed (ScrollRestoration only).
- `shared/package.json`'s exports map must gain every subpath the client imports.
- No credential, key or vault material is ever committed (repo is public). One-way arrow: no compose file, reverse-proxy config, network name, volume name or host path in this repo.
- Keep the existing Prettier config (no semicolons, single quotes, 2 spaces, import-sort plugin). `npm test` pins `TZ=Europe/Amsterdam`; `npm run test:second-tz` runs the shared suite under `TZ=Pacific/Auckland`; the clock is injected (fakes, not mocks).
- Functional style: pure functions, I/O at the edges; no silent error handling — fail loudly.
- Conventional commits `type(scope): message` with the Mistral Vibe trailer; worktree workflow; rebase + fast-forward only, never a merge commit; full suite on merged `main` locally before pushing; never push a branch straight onto remote `main`; after a push, `gh run watch <id> --exit-status`.
- Docs: durable docs flat in `docs/` (never dated); specs in `docs/specs/`; plans in `docs/plans/`; never use `superpowers` in a folder name.
- Never touch production: no SSH to the host, no `docker exec` against production, no secret-store reads.

## Review Focus

The five input classes most likely to bite, each pinned to the task that owns the code:

1. **WebView storage behavior on the target phone** — SW precache + offline reload, IndexedDB persistence across an app kill, and cookie survival across an app kill are unverified on real hardware (money's client has none of these). Pinned by the Task 2.1 gate BEFORE Task 2.4 builds the data layer on the assumption.
2. **DST off-by-one in meal-plan dates on screen** — current-plan detection and start+index rendering must go through `shared/src/dates.ts` only (UTC-midnight maths), with the new `todayLocal`/`dayIndex` helpers tested under both TZs. Pinned by Task 2.6's tests + the manual checklist.
3. **Stale-edit overwrite** — a recipe edit PUT with a stale `If-Match` → 412; the client must surface "changed elsewhere" and offer refetch + re-apply, never silently overwrite. Pinned by Task 2.5's pure decision-helper tests + a manual scenario.
4. **Concurrent shopping-list reorder** — the client sends the full id list; the server merges (never deletes); the client must reconcile via SSE refetch, not trust its local order. Pinned by Task 2.7 + the two-tab manual scenario.
5. **Build-output contract violations** — an inline script sneaking in (the CSP blocks it → blank page), or a hashed name not matching `static.ts`'s pattern (immutable caching missed). Pinned by Task 2.2's build integration test asserting output shape + budget.

---

## Task 2.1: On-device WebView spike (GATE)

**Parts:** A — the agent prepares the harness (unblocked, runs first). B — the owner runs the checklist on the Nord 2T (needs the owner's phone). **Tasks 2.4–2.8 are blocked until Part B passes.**

**Files (all under `tmp/spike/` in the worktree — gitignored, NEVER committed):**

- Create: `tmp/spike/page/index.html`, `tmp/spike/page/sw.js`, `tmp/spike/page/spike.js` — the minimal test page
- Create: `tmp/spike/apk/` — the throwaway Android project (one `MainActivity` + WebView)
- Create: `tmp/spike/CHECKLIST.md` — the owner's runbook (also pasted to the owner in chat)

**Part A steps (agent):**

- [ ] **Step 1: Write the spike page.** A single static page served by the real rm5k server (`STATIC_DIR=tmp/spike/page`): (a) registers `sw.js` — a hand-written SW that precaches the shell on install and serves navigations cache-first; the page displays SW state (registering / active / controlled); (b) IndexedDB — a button writes a timestamped record, the page lists all records on load (proves persistence); (c) auth — a login form posting to the real `POST /api/auth/login` and a "whoami" button fetching `GET /api/me`, displaying the status code (proves the `__Host-rm5k_session` cookie survives).
- [ ] **Step 2: Verify the page in desktop Firefox** against a local server (`PORT=8080`, `DB_PATH=tmp/spike/data/rm5k.db`, `STATIC_DIR=tmp/spike/page`, a user created via `./bin/rm5k users add`): SW registers, offline reload works (stop the server, reload), IDB persists across reload, login → whoami 200. Fix until all pass.
- [ ] **Step 3: Build the throwaway APK.** Minimal project under `tmp/spike/apk/`: one `MainActivity` whose WebView loads `http://localhost:8080`; JavaScript + DOM storage enabled; `CookieManager` accepting cookies; `android:usesCleartextTraffic="true"` (debug throwaway only — cleartext localhost via `adb reverse`); debug signing. Reuse money's downloaded toolchain binaries read-only (`/Users/bran/Source/money/android/` — put its JDK/SDK on PATH directly; do not run money's scripts, do not modify money, do not download anything). Copy money's Gradle wrapper files into the throwaway project. Skip dependency-verification metadata (throwaway, never distributed — deviation noted here). **Timebox:** if the build is blocked after a bounded effort, stop, prepare everything else, and report the blocker with the exact error — do not burn hours on toolchain archaeology.
- [ ] **Step 4: Write `tmp/spike/CHECKLIST.md`** — the owner runbook: `adb reverse tcp:8080 tcp:8080`; the exact server-start command; `adb install` of the APK; the Part B checks below; where to send results.
- [ ] **Step 5: Commit nothing** (`tmp/` is gitignored). Report the APK path + checklist to the controller for hand-off to the owner.

**Part B — the owner's checklist on the Nord 2T (the gate):**

1. Online: the page loads in the spike app; SW shows active/controlled.
2. Write an IDB record; log in; whoami → 200.
3. Airplane mode ON; reload → the page still loads (SW cache); the IDB record is still listed.
4. Force-stop the app (Settings → Apps → Force stop); reopen (airplane still ON) → the page loads from cache; the IDB record persists.
5. Airplane mode OFF; reopen; whoami → still 200 (the cookie survived the app kill).
6. Record pass/fail per item and send the results.

**Gate rule (spec §15):** if any item fails, STOP — the boot design is revisited with the owner before Task 2.4. If all items pass on the Nord 2T, Tasks 2.4+ proceed; the Fairphone (/e/OS) run stays deferred per the owner's 2027-01-01 decision, and phase 6's manual checks on the Fairphone remain mandatory before cutover.

---

## Task 2.2: Client build script, budget gate, shared exports

**Files:**

- Create: `client/build.ts`, `client/build.test.ts`, `client/scripts/budget.ts`, `client/scripts/budget.test.ts`, `client/src/main.tsx` (minimal placeholder screen), `client/src/boot.ts`, `client/src/style.css`
- Modify: `shared/package.json` (exports map), root `package.json` (scripts if needed)

**Interfaces:**

- Consumes: esbuild (root devDep); `@rm5k/shared/*` subpaths.
- Produces: `buildClient({ outdir, mode })` (production build + `--watch` dev mode), `renderIndexHtml(assets)`, `checkBudget(sizes)`; a `client/dist` shaped exactly per the static-serving contract.

- [ ] **Step 1: Expand `shared/package.json` exports** — add every subpath the client will import: `./types`, `./validate`, `./sorting`, `./string`, `./tags`, `./shopping-order`, `./dates`, `./linkify`, `./normalise` (each → `./src/<name>.ts`). Additive only; the server's existing imports keep working.
- [ ] **Step 2: Write `client/scripts/budget.test.ts` first** — `checkBudget({ jsGzip, cssGzip })` returns problems when over 80×1024 / 8×1024 bytes and `[]` under; boundary values exact. (JS gate amended from 60×1024 to 80×1024 by controller ruling 2027-01-01, ratified by the owner the same evening — measured React 19.3.1 floor alone is 69,117 B gzip, infeasible with the confirmed React 19 stack; spec §8.7 anticipates recalibration once real numbers exist; CSS stays 8 KB; sizes printed on every build so the gate can be tightened once real screens exist.) Run → FAIL. Implement `client/scripts/budget.ts` (zero-dep; gzip via `node:zlib` level 9; given a dist dir it finds the initial JS + CSS named by `index.html`, prints measured sizes always, exits non-zero on breach) → PASS.
- [ ] **Step 3: Write `client/build.test.ts` first** — `renderIndexHtml`: every `<script>` tag has a `src` (no inline), no `<style>`, no `style=` attributes, all asset paths root-relative `/assets/…`, names script + style + boot; `outdirRefusal` refuses a filesystem root, the repo, and `client/src`. Run → FAIL.
- [ ] **Step 4: Implement `client/build.ts`** modeled on `../money/client/build.ts` (read it), adapted: entries `src/main.tsx` (esm) + `src/boot.ts` (iife — classic blocking pre-paint script); `entryNames`/`assetNames: 'assets/[name]-[hash]'`; `jsx: 'automatic'`; `define: { 'process.env.NODE_ENV': … }`; `metafile: true`, `write: false`, then `writeOutputs` (byte-compare skip) + atomic `index.html` (tmp + rename); port money's outdir safety (`outdirRefusal`, `unexpectedEntries`, `prepare`); **no font entries** (system font stack, spec §8.6); copy `public/favicon.ico` → `dist/favicon.ico` and link it; fail on any esbuild warning; run the budget check at the end of every build (print sizes, fail on breach). `--watch` dev mode: rebuild on change, write new files → `index.html` → remove stale assets (money's ordering guarantee); verified manually, not unit-tested. Watch mode prints esbuild warnings loudly and keeps the last good build (money's pattern; controller ruling 2027-01-01, review minor accepted) — the fail-on-any-warning rule governs the production build that ships.
- [ ] **Step 5: `client/src/boot.ts`** — IIFE, no imports: reads `localStorage['theme-mode']` (`'light'`/`'dark'`), else `matchMedia('(prefers-color-scheme: dark)')` [call], sets `document.documentElement.dataset.theme` before first paint. `client/src/main.tsx` — minimal placeholder (`<h1>RM5K</h1>`, imports `./style.css`) proving the pipeline; the real app arrives in Task 2.3. `client/src/style.css` — minimal (brand background `#f3eed9`, system font stack).
- [ ] **Step 6: Build integration test** (in `build.test.ts`) — run `buildClient` into a temp dir; assert: every file under `assets/` matches `-[A-Z0-9]{8}\.[a-z0-9.]+$` (the `static.ts` `HASHED_NAME` shape — keep a copy of the regex in the test with a comment pointing at `server/src/http/static.ts`); every path `index.html` references exists on disk; no inline scripts; the budget passes.
- [ ] **Step 7: Check the import-sort plugin** (parked since phase 0) — create a scratch client file with unsorted imports, run prettier on it, and confirm `@trivago/prettier-plugin-sort-imports` actually reorders (the legacy `importOrder` patterns reference `./util`, `./pages`, `@mui/…`). If inert, fix the `importOrder` patterns for the new layout or drop the plugin — record what you did in the commit message.
- [ ] **Step 8: Verify end to end** — `npm run build:client` produces `client/dist` under budget with sizes printed; serve it (`STATIC_DIR=client/dist` against a local server) and load it in Firefox; `npm test && npm run test:second-tz && npm run typecheck && npm run lint && npm run format:check` all pass; the legacy baseline is intact (`npm run build`, `npm run test:legacy` 31/3).
- [ ] **Step 9: Commit** — `feat(client): esbuild build pipeline with budget gate and shared exports (phase 2)`.

---

## Task 2.3: Router, shell, theme, api helper, login — and the client-server contract

**Files:**

- Create: `client/src/router.ts` + test, `client/src/api.ts` + test, `client/src/app.tsx`, `client/src/login.tsx`, `client/src/theme.ts` + test; Modify `client/src/main.tsx`
- Modify: `server/src/auth/users.ts` + test, `server/src/cli.ts` (users add lowercases), `shared/src/validate.ts` + test, `server/src/api/meal-plans.ts` + test (days rejection)

**Interfaces:**

- Consumes: Task 2.2's build; `shared/` validators; the phase-1 API (contract of record: `server/src/api/*.ts` + `docs/curl-scenarios.md`).
- Produces: `matchRoute(pathname)` + `navigate` / legacy-hash redirect; `api(path, options)` throwing typed `ApiError`s; the app shell with auth gate + theme sync; the login screen.

- [ ] **Step 1: Case-insensitive email (owner decision 2027-01-01).** Server: `findByEmail` lowercases the query; `users add` (CLI) stores the email lowercased; tests: login with a differently-cased email succeeds, `users add` stores lowercased, existing exact-match tests updated. Client: the login form trims + lowercases the email before sending. Commit separately: `fix(server): case-insensitive email login (phase 2)`.
- [ ] **Step 2: Boundary trim policy [call].** `shared/src/validate.ts`: required string fields that are empty after trimming produce a field error (400) — recipe name, shopping text, meal-plan name, login email/password presence. Client form helpers trim before sending. Tests in `validate.test.ts`.
- [ ] **Step 3: Reject `days` in meal-plan POST/PATCH [call].** `validateMealPlan` (full and partial mode) rejects a `days` field with a message pointing at the `/api/meal-plans/:id/days` endpoints; server tests pin the 400. (Days are only written through the day endpoints.)
- [ ] **Step 4: `client/src/router.ts` (~60 lines) + test first.** Pure `matchRoute(pathname)` → `{ name, params } | null` for the spec §8.2 paths: `/` (→ meal-plans), `/recipes`, `/recipe/:id`, `/recipe/edit/:id`, `/meal-plans`, `/meal-plans/:id`, `/meal-plans/edit/:id`, `/meal-plans/select-recipe/:planId/:day/:meal`, `/shopping-list`; unknown → null (NotFound screen). `navigate(path)` (pushState + popstate), and the boot-time legacy redirect: `location.hash` starting with `#/` → `history.replaceState` to the path form. Tests: every path + params, unknown paths, hash conversion cases.
- [ ] **Step 5: `client/src/api.ts` + test first.** `api(path, { method, body, ifMatch })`: adds `X-RM5K-API-Client: 1` to every request, `Content-Type: application/json` + stringified body on mutations, `If-Match` when given; parses the error envelope `{ error: { code, message, fields? } }` into a typed `ApiError` (status, code, message, fields) and throws on any non-2xx; returns parsed JSON (or null for 204). Test against a real loopback stub server (node:http on 127.0.0.1:0): assert the headers sent, 204 → null, 401 / 400-with-fields / 412 / 426 → typed errors with the right fields.
- [ ] **Step 6: `client/src/theme.ts` + test.** Pure `resolveTheme(local, server)` (server value wins when present and valid, else local, else the boot default) and `nextTheme(current)`; the React wiring applies `data-theme` on `<html>` + persists to localStorage; after login, `GET /api/me`'s `themeMode` syncs (server wins, persisted locally); the toggle applies optimistically + `PATCH /api/me { themeMode }`.
- [ ] **Step 7: `client/src/app.tsx` + `client/src/login.tsx`.** Shell: header with nav links (Recipes / Meal plans / Shopping list), theme toggle, logout; auth gate — boot calls `GET /api/me`: 401 → login screen, 200 → app (user + themeMode in context). Login form: real `<label>`s, `autocomplete="username"` / `autocomplete="current-password"` (spec §8.6 — Proton Pass fills it in browsers and the WebView), submit → `POST /api/auth/login`; 401 → "Invalid credentials" message; 204 → enter the app. Logout → `POST /api/auth/logout` → login screen. Wire `main.tsx` to render the router + shell.
- [ ] **Step 8: Verify manually** against a local server in Firefox: login (wrong → message, right → app), logout, theme toggle persists across reload and matches the server value, a legacy `/#/recipes` URL redirects to `/recipes`, an unknown path → NotFound. Full suite + typecheck + lint + format green; legacy baseline intact.
- [ ] **Step 9: Commit** — `feat(client): router, shell, theme, api helper and login (phase 2)`.

---

## Task 2.4: Data layer (GATED on Task 2.1 Part B passing)

**Files:** Create `client/src/data/store.ts` + test, `client/src/data/idb.ts`, `client/src/data/events.ts` + test, `client/src/data/hooks.ts`, `client/src/data/index.ts`.

**Interfaces:**

- Consumes: Task 2.3's `api()`; `shared/src/types.ts` domain types.
- Produces: `useCollection(name)` / `useDoc(name, id)` hooks over per-collection stores `{ status, data, error, stale }`; the IndexedDB cache; the SSE subscription.

- [ ] **Step 1: `store.ts` + test first** — pure store logic: `applySnapshot(state, data)` (ready, not stale), `markStale(state)`, `applyError(state, error)`, `clearAll()` (401 → drop everything); a per-collection registry for `recipes`, `meal-plans`, `shopping-list`, `me`. Tests for every transition.
- [ ] **Step 2: `idb.ts`** — thin (~50-line) IndexedDB wrapper: one database, one object store per collection, `getCached(name)` / `putCached(name, data)`; JSON-serializable domain data only. No unit test in Node (no IDB) — verified manually + by the spike [call]; keep it thin so there is little to get wrong.
- [ ] **Step 3: Boot sequence** — on load: read cached collections from IDB → render immediately → fetch fresh → swap in → persist back to IDB. `hooks.ts` exposes `useCollection` / `useDoc`.
- [ ] **Step 4: `events.ts` + test** — `EventSource` on `/api/events` while the page is visible; on an event `{ collection, rev }` mark that collection stale + refetch debounced (~300 ms); close on `visibilitychange` hidden; on visible/online reopen + full revalidate. Pure debounce/refetch-decision logic unit-tested; the stream itself verified manually (two tabs).
- [ ] **Step 5: Mutations + 401** — all mutations through `api()`; optimistic updates only where trivial and safe (line `enabled` toggles, shopping-list text/reorder) with rollback + a minimal toast on failure; any 401 → clear stores + IDB cache → login screen.
- [ ] **Step 6: Verify manually** — boot renders from IDB then revalidates (reload with the server stopped shows last-known data); two browser tabs see each other's changes via SSE; a 401 (delete the session row server-side) drops to login. Full suite green.
- [ ] **Step 7: Commit** — `feat(client): data layer with IndexedDB cache and SSE revalidation (phase 2)`.

---

## Task 2.5: Recipes screens (list, view, edit)

**Files:** Create `client/src/pages/recipes/list.tsx`, `view.tsx`, `edit.tsx`, `client/src/pages/recipes/helpers.ts` + test, `client/src/components/{add-dialog,confirm-dialog}.tsx` (shared with other screens).

**Read first (spec of record):** `src/pages/recipes/{index,view,edit}.jsx`, `src/components/recipes/`, `src/components/{add-dialog,confirm-dialog}/`.

- [ ] **Step 1: List screen.** `sortRecipes` + `search` (shared — the >2-char gate lives in `search` itself) + `allTags` tag filter; multi-select with select-all; bulk delete behind a `<dialog>` confirm → `POST /api/recipes/delete { ids }`; "Add recipe" dialog (name only) → `POST /api/recipes { name }` → navigate to the new recipe; UI state (selection, filters, search open) persisted in sessionStorage via pure load/save/validate helpers (tested).
- [ ] **Step 2: View screen.** persons/time/tag chips; ingredients and steps with `enabled` toggles → `PATCH /api/recipes/:id/ingredients|steps/:lineId { enabled }` (optimistic + rollback); "Add enabled ingredients to shopping list" → `POST /api/shopping-list/from-recipe/:id` + toast; notes/source rendered through `linkifySplit` (shared) as real `<a href target="_blank" rel="noopener">` links.
- [ ] **Step 3: Edit screen.** Form: name, persons, time, tags (space-separated input → `normaliseTags`), ingredients/steps add-remove lines preserving `enabled` by id (pure `mergeLines` helper, tested), notes, source. Save → `PUT /api/recipes/:id` with `If-Match: <recipe.rev from GET>` and the full body; 400 → field errors shown; **412 → a "changed elsewhere" state offering refetch + re-apply** (pure decision helper tested — Review Focus 3); success → navigate to view.
- [ ] **Step 4: Verify manually** — every §5.3 recipe feature against the local server; full suite green.
- [ ] **Step 5: Commit** — `feat(client): recipes screens (phase 2)`.

---

## Task 2.6: Meal-plan screens (list, view, edit, select-recipe)

**Files:** Create `client/src/pages/meal-plans/{list,view,edit,select-recipe}.tsx` + `helpers.ts` + test; Modify `shared/src/dates.ts` + test (two new helpers).

**Read first:** `src/pages/meal-plans/{index,view,edit}.jsx`, `src/pages/recipes/select.jsx`, `src/components/meal-plan/`.

- [ ] **Step 1: Add `todayLocal(now: Date): string` and `dayIndex(start: string, date: string): number` to `shared/src/dates.ts`** (UTC-midnight maths; tests under BOTH `TZ=Europe/Amsterdam` and `TZ=Pacific/Auckland`; `todayLocal` formats the local calendar date as YYYY-MM-DD — the one place local time enters, everything else stays UTC-midnight).
- [ ] **Step 2: List screen.** Current plans first (`isCurrentPlan` with `todayLocal`), each showing today's meals (the day at `dayIndex(startDate, today)`); then the rest sorted by name; plans with `startDate: null` render without current logic and without dates (never crash — carried item); add (name dialog → `POST { name }`); delete behind confirm (`DELETE /api/meal-plans/:id`).
- [ ] **Step 3: View screen.** Days listed with their date (`addDays(startDate, index)` → `formatDate`); breakfast/lunch/dinner; free text linkified; `{ recipeId }` renders the recipe's name + `(Np)` + optional ingredients (from the recipes store) + a link to `/recipe/:id`; a **dangling `recipeId`** (recipe not in the store) renders a muted non-link "(recipe deleted)" placeholder [call].
- [ ] **Step 4: Edit screen.** Name + start date (date input, `isCalendarDate`-checked; `PATCH { name?, startDate? }` — sending `startDate: null` clears it); add day (`POST /:id/days`); delete day behind confirm (`DELETE /:id/days/:dayId` — the server renumbers by array order); each meal set to free text or a recipe via the select-recipe page.
- [ ] **Step 5: Select-recipe page** (`/meal-plans/select-recipe/:planId/:day/:meal`). Search recipes (shared `search`), pick one → `PUT …/:meal { value: { recipeId } }`; free-text option → `{ value: { text } }`; clear → `{ value: null }`; then navigate back to the plan.
- [ ] **Step 6: Verify manually** — §5.3 meal-plan features incl. a null-start plan and a dangling recipe reference; full suite green (both TZs).
- [ ] **Step 7: Commit** — `feat(client): meal-plan screens (phase 2)` (+ `feat(shared): todayLocal and dayIndex helpers` if separate).

---

## Task 2.7: Shopping list screen

**Files:** Create `client/src/pages/shopping-list/index.tsx` + `helpers.ts` + test.

**Read first:** `src/pages/shopping-list/index.jsx`, `src/components/shopping-list/`.

- [ ] **Step 1: List + add + edit + delete.** Items sorted by `position`; add input → `POST { text }` (appended) and opens inline editing with focus; inline text edit → `PATCH { text }` (optimistic + rollback); delete → `DELETE /:id`.
- [ ] **Step 2: Drag to reorder.** Pointer events (touch + mouse) with a drag handle per row (no long-press ambiguity with scrolling), auto-scrolling near edges, and an accessible fallback (move up/down buttons in edit mode); on drop → `PUT /api/shopping-list/order { ids: <full list> }` with the local order computed by a pure helper (tested; `updateOrder` in shared is the legacy port — use it for the optimistic preview); the server is authoritative — SSE refetch reconciles (Review Focus 4).
- [ ] **Step 3: Verify manually** — §5.3 shopping features + the two-tab concurrent-reorder scenario (add on one tab while reordering on the other: nothing lost, positions 1..n); full suite green.
- [ ] **Step 4: Commit** — `feat(client): shopping list screen (phase 2)`.

---

## Task 2.8: Parity pass and phase close

**Files:** Create `docs/manual-test.md`, `docs/architecture.md`; Modify as needed across `client/`.

- [ ] **Step 1: Scroll restoration.** Read `src/components/scroll-restoration/index.jsx` (recent legacy feature) and port the behavior at router level: restore scroll on back/forward once content has loaded; never override a user's own scroll [call — owner confirms in the phase summary]. Pure parts tested.
- [ ] **Step 2: Accessibility pass.** Real `<button>`s with `aria-label` instead of tooltip-only icons, `<dialog>` for every confirm, visible focus states, touch targets ≥ 44 px, real labels on every input.
- [ ] **Step 3: `docs/manual-test.md`** — every spec §5.3 feature as a checklist item, plus the two-tab live-sync scenarios, the stale-edit 412 scenario, the null-start plan and dangling-reference cases, and the mobile-emulation pass (Firefox responsive design mode). Run the whole checklist in desktop Firefox + mobile emulation; every item passes.
- [ ] **Step 4: `docs/architecture.md`** — durable record of the phase-2 decisions (client structure, data layer, boot sequence, the [call]s above, the deferred Fairphone spike).
- [ ] **Step 5: Final verification** — `npm run build:client` under budget with sizes printed; `npm test` + `npm run test:second-tz` + typecheck + lint + format:check all green; legacy baseline intact (`npm run build` OK, `test:legacy` 31 passed / 3 failed ScrollRestoration); the SPA dot-rule note confirmed now that `client/dist` exists (client routes have no dot in their last segment — `/recipe/:id`, `/meal-plans/select-recipe/…/:meal` — so the fallback serves them; record the confirmation).
- [ ] **Step 6: Commit** — `docs: manual test checklist and architecture record (phase 2)` + any fix commits.
- [ ] **Done when:** the spike passed on the Nord 2T, the manual checklist passes in desktop Firefox + mobile emulation, the budget gate passes, and the full suite is green. (Phase 2 complete — phases 3+ get their own plans.)

---

## Self-review (done while writing)

- **Spec coverage:** §5.3 inventory → Tasks 2.5–2.7 (+ 2.3 login/theme); §8.1 stack/build → 2.2; §8.2 routing → 2.3; §8.3 data layer → 2.4; §8.4 parity → 2.5–2.8; §8.6 theme/a11y/drag/login-form → 2.3/2.7/2.8; §8.7 budget → 2.2; §7.3 client contracts (If-Match, 426 header, order merge) → Global Constraints + 2.3/2.5/2.7; §13 testing → every task's tests + manual-test.md; §15 phase-2 spike → Task 2.1. §8.5 (SW), the offline indicator and the manifest → phase 3, deliberately out of scope here.
- **Step scan:** each step is one action with a checkable result; test steps name assertions, code steps name signatures and pinned values.
- **Type consistency:** the client imports only what the expanded exports map exposes (Task 2.2 Step 1) and the domain types of `shared/src/types.ts`; API shapes come from `server/src/api/*.ts` and `docs/curl-scenarios.md` (bare arrays for collections, domain objects for single resources, `{ error: { code, message, fields? } }` for errors).
- **Review Focus:** all five lines name their pinning task (2.1, 2.6, 2.5, 2.7, 2.2).
- **Proportion:** the plan decides what the implementer cannot read from the repo (decisions, contracts, gates); screen internals are deliberately left to the legacy code + the implementer.
