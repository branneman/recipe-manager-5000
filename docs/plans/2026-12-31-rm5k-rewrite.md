# RM5K Rewrite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Firebase/GitHub-Pages RM5K with an own-backend app — TypeScript server on `node:sqlite`, React PWA, Kotlin WebView shell — deployable as a cosign-signed container image under the host's app contract, with full feature parity and a tested Firebase migration.

**Architecture:** npm workspaces (`shared/` pure core imported by both server and client, `server/` zero-dep Node 24 TypeScript run directly, `client/` React bundled by esbuild), one Docker image serving static files + JSON API + SSE, deployed by the host's deployer after CI signs the image keyless. The private infra repo owns everything host-side; this repo owns the image and the behavior inside it (one-way arrow).

**Tech Stack:** Node 24.22.1 (exact pin; TypeScript type-stripping, erasable syntax only), `node:http`/`node:sqlite`/`node:crypto`/`node:zlib`/`node:test`, React 19 + react-dom (only client runtime deps), esbuild, Kotlin stdlib only (no AndroidX), GitHub Actions + cosign keyless, front door (host-owned).

**Spec:** `docs/specs/2026-12-31-rm5k-rewrite.md` — read it first; this plan argues from it. Markers **[owner]** / **[call]** in the spec are decisions already made; do not reopen them without the owner.

**Scope note:** phases 0–1 (foundations + server) are planned here at step level — they are the critical path everything else builds on. Phases 2–8 are planned at task level with files, interfaces and done-criteria; per house convention each later phase gets its own step-level plan in `docs/plans/` when it starts (the writing-plans scope check: one plan per subsystem).

## Global Constraints

Every task implicitly includes these (copied from the spec):

- Node pinned at exactly `24.22.1` via package.json `engines` (CI reads it with `node-version-file`); `.nvmrc` matches; Dockerfile base image pinned by digest. Exact pin, not a range — controller ruling 2027-01-01 (Task 0.4): a floating `>=24.22.1` resolved to Node 26 in CI and broke the legacy `node-pty` native build; dev, CI and prod run the identical Node.
- TypeScript run directly by Node: erasable syntax only (no `enum`, `namespace`, parameter properties); relative imports carry the `.ts` extension (`.tsx` in client); type-only imports use `import type`; `tsc --noEmit` passes for root and client tsconfigs.
- Server workspaces (`shared`, `server`): **zero third-party runtime dependencies**, test-enforced. Client runtime allowlist: `react`, `react-dom` only, test-enforced. APK: Kotlin stdlib only; every Gradle artifact pinned in `android/gradle/verification-metadata.xml`.
- No credential, key or vault material is ever committed (repo is public). The hostname may be committed (public DNS, owner 2026-12-31), but code stays host-agnostic: origin from env, requests validated against the received `Host` header.
- One-way arrow: no compose file, no reverse-proxy config, no network name, no volume name, no host path in this repo. The host declaration lives in the private infra repo (owner's workstream).
- Keep the existing Prettier config (no semicolons, single quotes, 2 spaces, import-sort plugin).
- `npm test` pins `TZ=Europe/Amsterdam`; the clock is injected (fakes, not mocks); pure functions are tested first (TDD).
- Functional style: pure functions, I/O at the edges; no silent error handling — fail loudly, exit non-zero (on the host, exit codes are the alerting interface).
- Conventional commits `type(scope): message`; worktrees for anything substantial (`npm ci` in the worktree first); rebase + fast-forward only, never a merge commit; full suite on the merged `main` locally before pushing; never push a branch straight onto remote `main`; after a push, `gh run watch <id> --exit-status`.
- Docs: durable docs flat in `docs/` (never dated); specs in `docs/specs/YYYY-MM-DD-<slug>.md`; plans in `docs/plans/` under the same name; never use `superpowers` in a folder name.
- Server: container port 8080; `GET /version` returns the built commit SHA; `GET /health` fails closed; migrations run at container start in a transaction; image runs as uid 1000; scrypt at N=2¹⁷, r=8, p=1 (one check holds 128 MiB — this drives the host-side memory sizing, declared in the private infra repo).
- Never touch production: no SSH to the host, no `docker exec` against production, no secret-store reads. Production runs are the owner's.

## Review Focus

The five input classes most likely to bite, each pinned to the task that owns the code:

1. **Concurrent shopping-list reorder that omits an item the other person just added** — must merge, never delete, positions stay 1..n. Pinned by the ordering-invariant tests in Task 1.5 (`server.test.ts`) and the two-device manual scenario (phase 2/3 manual checklist).
2. **Firebase export quirks** — arrays-as-objects with holes, missing `id`/`order`, ISO datetimes in `start`, dangling recipe UUIDs, untrimmed/empty tags. Pinned by the fixture test in phase 5 (spec §5.2 lists every quirk; the fixture must cover each).
3. **Stale client shell after a deploy** — old SW-cached client vs new server must not 426-loop. Pinned by the loop-guard client test in phase 3 and the manual update scenario.
4. **DST off-by-one in meal-plan dates** (current-plan detection, start + day index). Pinned by `shared/src/dates.test.ts` (Task 0.3) run under `TZ=Europe/Amsterdam` and a second zone, plus phase 2 screen tests.
5. **WebView storage behavior on /e/OS** — SW precache, IndexedDB persistence and cookie survival across an app kill are unverified on the target phones (money's client has none of these). Pinned by the on-device spike gate, phase 2 Task 2.1, _before_ the data layer is built on the assumption.

(Also pinned in tasks, not listed above: login brute force → limiter tests in Task 1.4; log leakage of user data → leak test in Task 1.5.)

---

## Phase 0 — Foundations

### Task 0.1: Workspace scaffolding

**Files:**

- Modify: `package.json` (root), `.nvmrc`, `.gitignore`
- Create: `tsconfig.json`, `client/tsconfig.json`, `shared/package.json`, `server/package.json`, `client/package.json`

**Interfaces:**

- Produces: workspace names `@rm5k/shared`, `@rm5k/server`, `@rm5k/client`; root scripts `check:workspaces`, `typecheck`, `test`, `lint`, `format`, `format:check`, `build:client`, `prepare`.

- [ ] **Step 1: Rewrite root `package.json`** — keep `name`, `private: true`, `type: "module"` and the existing `prettier` key **unchanged** (import-sort config lives there); set `engines: { "node": "24.22.1" }` (exact pin — see Global Constraints), `workspaces: ["shared", "server", "client"]`, and scripts modeled on money's: `"check:workspaces": "node scripts/check-workspaces.ts"`, `"typecheck": "npm run check:workspaces && tsc --noEmit && tsc --noEmit -p client"`, `"test": "TZ=Europe/Amsterdam node --test 'shared/**/*.test.ts' 'server/**/*.test.ts' 'client/**/*.test.ts' 'scripts/**/*.test.ts'"`, `"lint"`/`"format"`/`"format:check"` via `git ls-files -z` piped to eslint/prettier (money's pattern), `"build:client": "node client/build.ts client/dist"` (script arrives in phase 2; wiring now is fine), `"prepare": "git config core.hooksPath .githooks"`. Remove the old `start`/`build`/`deploy`/vitest scripts only when phase 2 replaces them — until then the old app must still build.
- [ ] **Step 2: Write `tsconfig.json`** — `strict`, `noEmit`, `module: "nodenext"`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`; exclude `client/`. Write `client/tsconfig.json` — DOM + Node types, `module: "esnext"`, `moduleResolution: "bundler"`, includes `client/`.
- [ ] **Step 3: Write the three workspace `package.json` files** — each `"name": "@rm5k/<dir>"`, `"type": "module"`, `"private": true`; `client/package.json` carries `dependencies: { "react": "^19", "react-dom": "^19" }` (exact versions pinned by the lockfile).
- [ ] **Step 4: Update `.nvmrc`** to `24.22.1`; extend `.gitignore` with `node_modules/`, `client/dist/`, `tmp/`, `.githooks` is committed (not ignored).
- [ ] **Step 5: Verify** — Run: `nvm use && npm install` (or `npm ci` once a lockfile exists). Expected: installs clean, `node --version` = 24.22.1.
- [ ] **Step 6: Commit** — `git add package.json .nvmrc .gitignore tsconfig.json client/tsconfig.json shared/package.json server/package.json client/package.json package-lock.json && git commit -m "chore: Workspace scaffolding for the rewrite (phase 0)"`

### Task 0.2: Tooling and repository checks

**Files:**

- Create: `eslint.config.js`, `scripts/workspaces.ts`, `scripts/check-workspaces.ts`, `scripts/check-dependencies.ts`, `scripts/check-dependencies.test.ts`, `.githooks/pre-commit`
- Modify: `package.json` (devDependencies)

**Interfaces:**

- Consumes: workspace manifests from Task 0.1.
- Produces: `readWorkspaces(root)`, `linkProblems(...)` (money's `scripts/workspaces.ts` pattern); the dependency allowlist test that fails CI on any unlisted runtime dependency.

- [ ] **Step 1: Write the failing test** — `scripts/check-dependencies.test.ts`: asserts (a) `shared` and `server` manifests have empty `dependencies`/`optionalDependencies` (only `@rm5k/*` allowed), (b) `client` runtime dependencies ⊆ `{react, react-dom}` plus `@rm5k/*`. Run: `TZ=Europe/Amsterdam node --test scripts/check-dependencies.test.ts`. Expected: FAIL (checker not written).
- [ ] **Step 2: Implement `scripts/workspaces.ts` + `scripts/check-dependencies.ts` + `scripts/check-workspaces.ts`** — port money's `scripts/workspaces.ts` (`readWorkspaces`, `linkProblems` — the worktree-without-`npm ci` silence turned into an error naming the fix); the dependency checker reads manifests via `readWorkspaces` and exits non-zero naming the offending workspace and dependency.
- [ ] **Step 3: Run test to verify it passes** — same command. Expected: PASS.
- [ ] **Step 4: Add devDependencies** (root `package.json`): `typescript` (6.x), `@types/node` (^24), `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, `prettier`, `@trivago/prettier-plugin-sort-imports` (existing version), `esbuild`, `@types/react`, `@types/react-dom`. Write `eslint.config.js` (typescript-eslint recommended + prettier config, money's shape).
- [ ] **Step 5: Write `.githooks/pre-commit`** — runs `npm run typecheck && npm run lint && npm run format:check && npm test`; executable; never bypassed with `--no-verify`.
- [ ] **Step 6: Verify** — Run: `npm run typecheck && npm test`. Expected: both pass (empty suites pass).
- [ ] **Step 7: Commit** — `git add eslint.config.js scripts/ .githooks/ package.json package-lock.json && git commit -m "chore: Tooling and repository checks (phase 0)"`

### Task 0.3: `shared/` pure core — ported behaviour tests first

**Files:**

- Create: `shared/src/sorting.ts` + `sorting.test.ts`, `shared/src/string.ts` + `string.test.ts`, `shared/src/tags.ts` + `tags.test.ts`, `shared/src/shopping-order.ts` + `shopping-order.test.ts`, `shared/src/dates.ts` + `dates.test.ts`, `shared/src/linkify.ts` + `linkify.test.ts`, `shared/src/normalise.ts` + `normalise.test.ts`, `shared/src/types.ts`

**Interfaces:**

- Consumes: the existing tests under `src/` (behaviour spec of record).
- Produces: pure functions both server and client import — `sortRecipes`, `allTags`, `updateOrder`, `normaliseTags`, `rtdbArrayToArray`, `addDays`, `isCurrentPlan`, `formatDate`, `linkifySplit`, and the domain types `Recipe`, `MealPlan`, `MealValue`, `ShoppingItem`, `Day`, `IngredientLine`.

- [ ] **Step 1: Port `src/util/sorting.test.js` → `shared/src/sorting.test.ts`** (node:test + `node:assert/strict`, same cases, same expected values). Run: `TZ=Europe/Amsterdam node --test shared/src/sorting.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 2: Implement `shared/src/sorting.ts`** to make it pass. Re-run. Expected: PASS.
- [ ] **Step 3: Repeat steps 1–2 per module**, porting in this order: `src/util/string.test.js` → `string.ts`; the `allTags` cases of `src/pages/recipes/index.test.js` → `tags.ts`; the `updateOrder` cases of `src/pages/shopping-list/index.test.js` → `shopping-order.ts`. Read each source test and its implementation under `src/` first — the code is the spec of record.
- [ ] **Step 4: Write `dates.test.ts` first** — cases: `addDays('2026-03-28', 1)` = `'2026-03-29'` across the DST boundary (Europe/Amsterdam switches 2026-03-29); `isCurrentPlan` with today inside/outside start..start+days; `formatDate` via `Intl.DateTimeFormat`. Implement `dates.ts` using UTC-midnight `Date` maths on the `YYYY-MM-DD` strings (spec §8.3). Run under **two** zones: `TZ=Europe/Amsterdam node --test shared/src/dates.test.ts` and `TZ=Pacific/Auckland node --test shared/src/dates.test.ts`. Expected: PASS in both.
- [ ] **Step 5: Write `linkify.test.ts` + `normalise.test.ts` first** — linkify: URLs (http/https) split out of free text, surrounding text preserved; normalise: tags trimmed/deduped/empties removed, RTDB arrays-as-objects (numeric keys, holes) → real arrays. Implement, run, PASS.
- [ ] **Step 6: Write `shared/src/types.ts`** — the domain types exactly as spec §7.2/§5.2 define them (meal values `null | { text } | { recipeId }`; days as ordered arrays; ingredients/steps `[{id, text, enabled}]`).
- [ ] **Step 7: Verify** — Run: `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 8: Commit** — `git add shared/ && git commit -m "feat(shared): Pure core with ported behaviour tests (phase 0)"`

### Task 0.4: CI (static-analysis + tests)

**Files:**

- Create: `.github/workflows/ci.yml`

- [ ] **Step 1: Write `.github/workflows/ci.yml`** with two jobs now — `static-analysis` (checkout pinned by SHA with `persist-credentials: false`, setup-node pinned by SHA with `node-version-file: package.json` + `cache: npm`, `npm ci`, `npm run typecheck`, `npm run lint`, `npm run format:check`) and `tests` (same setup, `npm test`). Copy action SHAs from `../money/.github/workflows/ci.yml`. The `image`, `android` and `publish` jobs arrive in phases 4 and 6 — do not add them yet.
- [ ] **Step 2: Push and watch** — push the branch, `gh run watch <id> --exit-status`; on failure `gh run view <id> --log-failed`. Fix until green.
- [ ] **Step 3: Integrate per conventions** — rebase onto `main`, ff-merge locally, run the full suite on merged `main`, push, watch the run.
- [ ] **Done when:** CI is green on a push to `main`. (Phase 0 complete.)

## Phase 1 — Server foundation

### Task 1.1: Database layer

**Files:**

- Create: `server/src/db/open.ts`, `server/src/db/migrate.ts`, `server/src/db/migrations/001_initial.sql`, `server/src/db/queries.ts`, `server/src/db/open.test.ts`, `server/src/db/migrate.test.ts`

**Interfaces:**

- Consumes: `shared/src/types.ts` (Task 0.3).
- Produces: `openDatabase(path: string): DatabaseSync` (WAL + `foreign_keys=ON`; `:memory:` supported for tests), `applyMigrations(db): void` (applies pending `migrations/*.sql` in filename order inside one transaction, records `schema_version` in `meta`), row↔domain mappers in `queries.ts`.

- [ ] **Step 1: Write `migrate.test.ts` first** — cases: a fresh `:memory:` db ends with `schema_version = '1'` in `meta` and all spec §7.2 tables present; running `applyMigrations` twice is a no-op the second time; a `STRICT` table rejects a wrong-typed insert. Run: `TZ=Europe/Amsterdam node --test server/src/db/migrate.test.ts`. Expected: FAIL.
- [ ] **Step 2: Write `001_initial.sql`** — the spec §7.2 schema verbatim (users, sessions, recipes, meal_plans, shopping_items, meta; `STRICT` tables; `CHECK (theme_mode IN ('light','dark'))`).
- [ ] **Step 3: Implement `open.ts` + `migrate.ts`** — `node:sqlite` `DatabaseSync`; `PRAGMA journal_mode=WAL` (skip for `:memory:`), `PRAGMA foreign_keys=ON`; migrations read from `server/src/db/migrations/` sorted by name, each applied in a transaction, `meta.schema_version` updated. Re-run the test. Expected: PASS.
- [ ] **Step 4: Write `queries.ts` + its test** — insert/fetch mappers for each collection converting SQLite rows (JSON columns parsed) to the `shared/` domain types and back. Test round-trips one of each. PASS.
- [ ] **Step 5: Commit** — `git add server/src/db/ && git commit -m "feat(server): Database layer with startup migrations (phase 1)"`

### Task 1.2: Domain validation in `shared/`

**Files:**

- Create: `shared/src/validate.ts` + `validate.test.ts`

**Interfaces:**

- Produces: `validateRecipe(input): FieldError[]`, `validateMealPlan`, `validateShoppingItem`, `validateMealValue` — pure functions returning field-tagged errors (max lengths, types, enums per spec §7.3); the server maps them to `400 { error: { code: "validation", fields } }`.

- [ ] **Step 1: Write `validate.test.ts` first** — valid inputs pass; over-long name, wrong-typed tags, invalid meal value, empty shopping text each produce the expected field error. Run → FAIL.
- [ ] **Step 2: Implement `validate.ts`** → PASS. Commit: `feat(shared): Boundary validation (phase 1)`.

### Task 1.3: HTTP layer

**Files:**

- Create: `server/src/http/router.ts`, `body.ts`, `cookies.ts`, `reply.ts`, `errors.ts`, `headers.ts`, `origin.ts`, `compress.ts`, `static.ts` + a `*.test.ts` beside each

**Interfaces:**

- Produces: `Router` with `add(method, pattern, handler)` and `handle(req, res)`; `readJson(req, limitBytes)`; `Reply = { status, headers, body }` with `jsonReply`/`emptyReply`; `ApiError` → `{ error: { code, message } }`; frozen `SECURITY_HEADERS` (spec §7.4: strict CSP with no inline script, nosniff, Referrer-Policy, COOP, CORP, named-feature Permissions-Policy, X-Frame-Options DENY — **no HSTS**) and `NO_STORE`; `crossSiteProblem(headers)` (port money's `server/src/http/origin.ts`: Origin must parse canonically, be http(s), name the received `Host`; `Sec-Fetch-Site` same-origin); `acceptsGzip`/`gzipReply`/`VARY` (port money's `compress.ts`); `serveStatic(root, path)` with spec §7.5 cache rules + SPA fallback to `index.html` for unknown non-`/api` paths.

- [ ] **Step 1: Write each module's test first, then the module** (money's `server/src/http/*.test.ts` are the models). Order: `reply.ts`/`errors.ts` → `headers.ts` (assert every header present and frozen) → `origin.ts` (no Origin, unparseable, non-canonical, wrong host, cross-site `Sec-Fetch-Site` all refused; same-origin passes) → `body.ts` (size limit → 413, bad JSON → 400) → `cookies.ts` → `router.ts` (pattern params, 404, 405) → `compress.ts` (gzip q-values, `Vary`) → `static.ts` (cache headers per file class, SPA fallback, path traversal refused).
- [ ] **Step 2: Run the whole http suite** — `TZ=Europe/Amsterdam node --test 'server/src/http/*.test.ts'`. Expected: PASS.
- [ ] **Step 3: Commit** — `git add server/src/http/ && git commit -m "feat(server): HTTP layer (phase 1)"`

### Task 1.4: Auth

**Files:**

- Create: `server/src/auth/password.ts`, `session.ts`, `limiter.ts`, `users.ts` + tests

**Interfaces:**

- Produces: `hashPassword(password): string` (`scrypt$N$r$p$salt$hash`, N=2¹⁷ r=8 p=1, random salt), `verifyPassword(password, hash): boolean` (`timingSafeEqual`, refuses malformed hashes); `createSession(db, userId): token` (32 random bytes base64url; only SHA-256 stored), `sessionUser(db, token): User | null` (expiry + sliding refresh older than 7 days), cookie `__Host-rm5k_session` (`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000`); `LoginLimiter` (5 attempts per 15 min per IP+email, in memory; IP from `X-Forwarded-For`, trusted per spec §7.4); user queries (`createUser`, `findByEmail`, `verifyLogin`, `setThemeMode`).

- [ ] **Step 1: Write tests first** — password round-trip, wrong password refused, tampered/malformed hash refused; session created → lookup returns the user, expired session refused, sliding refresh extends; limiter allows 5 then blocks the 6th within the window; `verifyLogin` returns generic failure for unknown email and wrong password alike.
- [ ] **Step 2: Implement each module** (money's `server/src/auth/` is the model; scrypt needs `maxmem` raised above Node's 32 MiB default — money's `password.ts` shows how). Run → PASS.
- [ ] **Step 3: Commit** — `git add server/src/auth/ && git commit -m "feat(server): Auth — scrypt, sessions, rate limiting (phase 1)"`

### Task 1.5: API, SSE and server assembly

**Files:**

- Create: `server/src/api/auth.ts`, `recipes.ts`, `meal-plans.ts`, `shopping-list.ts`, `me.ts`, `server/src/events/hub.ts`, `server/src/server.ts`, `server/src/main.ts`, `server/src/server.test.ts` (tier-2)

**Interfaces:**

- Consumes: everything from Tasks 0.3–1.4.
- Produces: `createServer(config): http.Server` (config: `{ dbPath, staticDir, revision, apiMajor }`); the full spec §7.3 API; SSE hub (`subscribe(res)`, `publish({collection, id?, rev})`, 25 s heartbeat comment, `retry:` hint); `main.ts` env config (`PORT`, `DB_PATH`, `STATIC_DIR`, `REVISION`) that **refuses to start** when a required directory is missing/unwritable, applies migrations at start, listens on `PORT`.

- [ ] **Step 1: Write `server.test.ts` first** — starts the real server on `127.0.0.1` port 0 against a temp db dir. Cases, per spec §13: login → cookie → `/api/me`; logout; wrong credentials → generic 401; origin/CSRF rejections (missing Origin, Origin not naming Host, cross-site `Sec-Fetch-Site`, non-JSON content type on a mutation); every endpoint's happy path; error paths 400 (validation), 401, 404, 412 (`PUT /api/recipes/:id` with stale `If-Match`), 426 (client major below server major); **ordering invariants**: after any sequence of add/move/delete/reorder — including a reorder whose id list omits an item — positions are 1..n, no gaps, no item lost, omitted items appended in previous relative order (spec §7.3 merge semantics), unknown ids → 400; SSE delivers an event after a mutation (connect a raw client, mutate, assert the event arrives); security headers on every response; `Cache-Control: no-store` on `/api/*`; static serving + SPA fallback; gzip with `Vary` when accepted; `/health` and `/version` (commit SHA); `X-RM5K-API` header present.
- [ ] **Step 2: Implement the API modules + hub + `server.ts` + `main.ts`** until the suite passes. Every mutation: one transaction, bump global `rev` in `meta`, emit SSE **after** commit. Recipe `PUT` requires `If-Match: <rev>` → 412 if stale. Responses carry `X-RM5K-API: <major>`; a lower `X-RM5K-API-Client` → 426.
- [ ] **Step 3: Run the full suite** — `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit** — `git add server/src/ && git commit -m "feat(server): Full API, SSE and server assembly (phase 1)"`

### Task 1.6: CLI skeleton and curl scenarios

**Files:**

- Create: `server/src/cli.ts`, `bin/rm5k`, `docs/curl-scenarios.md`

- [ ] **Step 1: Implement `cli.ts`** — dispatch `serve` (runs `main.ts`), `users add|passwd|list|remove <email>` (`add`/`passwd` prompt for the password with no echo — read from the tty, not stdin pipes), and usage text with non-zero exit on unknown commands (exit codes are the alerting interface). `import-firebase` and `backup` appear as usage lines now, implemented in phase 5.
- [ ] **Step 2: Write `bin/rm5k`** — `#!/usr/bin/env node` wrapper importing `cli.ts` (the image puts this on PATH; money's `bin/money` is the model).
- [ ] **Step 3: Write `docs/curl-scenarios.md`** — cookie-jar curl scenarios against a local server: login, list recipes, create recipe, toggle ingredient, reorder shopping list (including the omit-an-item merge case), SSE stream, 426 with an old client header.
- [ ] **Step 4: Verify** — run every scenario in the doc against `node server/src/main.ts` locally. Expected: all pass.
- [ ] **Step 5: Commit** — `git add server/src/cli.ts bin/ docs/curl-scenarios.md && git commit -m "feat(server): CLI skeleton and curl scenarios (phase 1)"`
- [ ] **Done when:** all server tests pass and the curl scenarios work against a local server. (Phase 1 complete.)

## Phase 2 — Web app parity (task level; step-level plan written when the phase starts)

**Gate first — Task 2.1: on-device spike** [call, builder check]. Files: a throwaway minimal page (hand-written SW + IndexedDB + cookie) served by the dev server; `adb reverse tcp:8080 tcp:8080`; both target phones' **system WebView**. Verify: precache + offline reload, IndexedDB persistence across an app kill, cookie survival across an app kill. If either WebView misbehaves, stop and revisit the boot design with the owner before Task 2.4. **Done when:** the spike passed on both phones.

- **Task 2.2: client build script.** Files: `client/build.ts` (esbuild: hashed assets under `assets/`, root-relative paths, generated `index.html` naming what it wrote, classic blocking pre-paint boot script setting `data-theme` from localStorage, no inline script/style), `client/scripts/budget.ts` (fails the build over budget — spec §8.7 gate, prints measured sizes), `client/src/main.tsx`. Consumes: `@rm5k/shared`. Done when: `npm run build:client` produces `client/dist` under budget.
- **Task 2.3: router, shell, login.** Files: `client/src/router.ts` (~60 lines, History API, spec §8.2 paths, legacy `#/…` redirect), `client/src/app.tsx` (shell + theme sync via `PATCH /api/me`), `client/src/login.tsx` (autocomplete attributes per spec §8.6). Done when: login/logout works against the local server in Firefox.
- **Task 2.4: data layer.** Files: `client/src/data/` (per-collection stores `{status, data, error, stale}`, `useCollection`/`useDoc`, ~50-line IndexedDB wrapper, `api()` helper with typed errors, SSE subscription with visibility handling and debounced refetch, 401 → drop cache → login). Done when: boot renders from IndexedDB then revalidates; two browser tabs see each other's changes via SSE.
- **Task 2.5–2.7: screens.** Recipes list/view/edit (search >2 chars, diacritics-insensitive, tag filter, multi-select + bulk delete behind confirm, sessionStorage UI state, persisted `enabled` toggles, add-enabled-ingredients, linkified notes/source, edit preserving line `enabled` by id); meal plans list/view/edit (current-first with today's meals, day add/delete with renumber, select-recipe page, recipe references rendering name + `(Np)` + optional ingredients); shopping list (inline add/edit with focus, pointer-event drag with handle + auto-scroll + move up/down fallback, delete). Files: `client/src/pages/…`. Done when: every spec §5.3 feature works against the local server.
- **Task 2.8: parity pass.** Theme toggle persisted per user; a11y pass (real buttons, aria-labels, `<dialog>`, focus states, ≥44 px targets); scroll-restoration parity check against `src/components/scroll-restoration/` (recent feature — confirm intended behavior and port or consciously drop); `docs/manual-test.md` written and passing in desktop Firefox + mobile emulation. Done when: the manual checklist passes and the budget script passes. (Phase 2 complete.)

## Phase 3 — PWA (task level)

- **Task 3.1: service worker.** Files: `client/src/sw.js` + precache-list/build-hash injection in `client/build.ts` (from esbuild's metafile); cache-first navigations, cache-first hashed assets, `/api/*` never cached, old caches deleted on activate. Done when: offline launch serves the shell.
- **Task 3.2: offline read mode + update flows.** Files: `client/src/data/` offline indicator + disabled mutating controls; update banner (non-blocking, skipWaiting on cold start); **the 426 forced-update path with loop guard** (spec §7.3: blocking "Update required" state, skipWaiting, one automatic reload per session, manual button after). Done when: offline launch shows last-known data with indicator; a new deploy shows the banner; a simulated 426 forces exactly one reload then holds the blocking state.
- **Task 3.3: manifest + icons.** Files: `client/src/manifest.webmanifest` (spec §8.5), maskable icon variants from the existing PNGs. Done when: installable PWA in Chrome; spec §13 performance check documented and run on the Nord 2T. (Phase 3 complete.)

## Phase 4 — Image & deploy path (task level)

- **Task 4.1: Dockerfile + .dockerignore.** Modeled on `../money/Dockerfile` (spec §10.1): two stages from `node:24.22.1-slim` pinned by digest; stage 1 builds the client; stage 2 copies `shared/`+`server/` source, `npm ci --omit=dev --ignore-scripts` for exactly those workspaces, `bin/rm5k` on PATH, `/data` + `/app-data` (0700) owned by uid 1000, built client read-only root-owned, `PORT=8080` `EXPOSE`, `REVISION` from build arg + OCI label, `USER node`, `STOPSIGNAL SIGKILL`, `CMD ["sleep", "infinity"]`.
- **Task 4.2: `scripts/check-image.sh`.** Modeled on money's (spec §10.2): `--pull=never --network none`; asserts usage-line non-zero exit, `/health` + `/version`, uid 1000, no third-party `node_modules`, refusal to start with a missing data dir.
- **Task 4.3: CI `image` + `publish` jobs.** Extend `.github/workflows/ci.yml` per spec §10.3: `image` on every push/PR (build + check-image); `publish` on `main` only (needs all, `packages: write` + `id-token: write`, concurrency group, rebuild + check, push `:<commit>` first, **cosign keyless sign** with `commit`/`signed_at` annotations — cosign v3.1.6 via `sigstore/cosign-installer` pinned by SHA — then move `:latest` only if `main`'s head matches, verified by reading the digest back).
- **Task 4.4: `docs/infra.md` + `.env.example`.** Spec §10.4: image, command, port, env var names, directories, health/version endpoints, memory expectation (scrypt-driven), backup snapshot command, one-way arrow statement; no volume names or host paths.
- **Owner step (not a repo task):** go-live step 1 (spec §11) — declare the stack enabled **without** a front-door route or app network; container redeploys on every push to `main` but stays unreachable. Done when: `check-image.sh` passes locally + CI, a signed `:latest` exists on GHCR, and the owner confirms the unexposed container is healthy. (Phase 4 complete.)

## Phase 5 — Migration tooling (task level)

- **Task 5.1: transform functions + fixture.** Files: `shared/src/migrate.ts` (pure `firebase → domain rows`, spec §12 normalisation rules), `fixtures/firebase-export.json` covering **every** spec §5.2 quirk, `shared/src/migrate.test.ts`. Done when: the fixture test passes and every quirk has a case.
- **Task 5.2: `import-firebase` command.** Files: `server/src/cli.ts` extension — `--export`, `--dry-run`, `--replace` guard on non-empty db, `--map-uid`, one transaction, printed report (counts in/out, dropped/coerced values, dangling refs), non-zero exit on unexpected shapes. Done when: a dry run against the fixture reports zero unexpected shapes.
- **Task 5.3: `users` CLI complete + `backup` command.** `users add|passwd|list|remove` with no-echo prompts; `rm5k backup` = `VACUUM INTO` fixed-name `backup.db` via temp+rename (spec §7.6). Done when: CLI tests pass; owner dry-runs the real export (owner-provided, never committed) with zero unexpected shapes. (Phase 5 complete.)

## Phase 6 — Android shell (task level)

- **Task 6.1: toolchain.** Files: `android/toolchain.sh` (pinned Temurin 21 + SDK packages, SHA-256 checks, no `sdkmanager`), `android/loadenv.bash`, Gradle wrapper with `distributionSha256Sum`, `gradle/verification-metadata.xml` (regenerated per money's `docs/android.md` procedure on macOS + Linux).
- **Task 6.2: app module.** Files: `android/app/` — `MainActivity`, `Web` (WebView setup per spec §9), `update/` (`UpdatePolicy`, `Updates`, `InstallReceiver` modeled on money's), `offline.html`, resources (splash, theme-matched colors, adaptive icon), `minSdk 34`, `applicationId` per spec §16.3 (owner confirms), base URL as Gradle property with committed default. JVM unit tests for the update decisions and the origin check; lint + Kotlin warnings fail the build.
- **Task 6.3: CI + release workflow.** Files: `.github/workflows/ci.yml` `android` job (toolchain + `./gradlew test lint assembleDebug`), `.github/workflows/android-release.yml` (tag `android-vX.Y.Z` on `main` only, versionCode arithmetic, signed APK + `android-manifest.json` as a GitHub release). **Owner step:** create the `android-release` GitHub environment restricted to `android-v*` tags with the keystore secrets; generate the release keystore once outside the repo and back it up twice.
- **Done when:** the release APK installs on both phones, launches to content with no white flash, survives an app kill without logging out, opens external links in the default browser, and self-updates from a published release. (Phase 6 complete.)

## Phase 7 — Cutover (task level; mostly the owner's runbook)

- **Task 7.1: `docs/cutover.md`.** The spec §12 checklist with the host-specific commands marked as living in the private infra repo; the GitHub Pages "moved" page (published from this repo via the existing gh-pages flow; may name the origin).
- **Owner steps:** hold the stack's deploys (host command) → RTDB read-only → final export → import → verify report → go-live step 2 (front-door route + app network, scheduled per the owner's runbook) → smoke test through the front door → release hold → moved page → 2-week grace → delete the Firebase project.
- **Task 7.2: deletions + readme.** Delete `src/`, `cra.md`, the gh-pages deploy and the Firebase dependencies; rewrite `readme.md`; move settled decisions into durable docs (spec §14). Done when: the old app is gone and the new one is the only path. (Phase 7 complete.)

## Phase 8 — Optional (ask first)

Offline shopping-list outbox (queued edits replayed in order, last-write-wins conflicts surfaced in a toast); keep-screen-awake (`navigator.wakeLock` or a minimal bridge). Not planned until the owner asks.

---

## Self-review (done while writing)

- **Spec coverage:** every spec section maps to a task — §3 constraints → Global Constraints; §5 parity → Tasks 0.3, 2.5–2.8; §7 server → Phase 1; §8 client → Phase 2–3; §9 android → Phase 6; §10 image/CI → Phase 4; §11 backup/infra → Tasks 4.4, 5.3 + owner steps; §12 migration → Phase 5, 7; §13 testing → every task's tests + Review Focus; §15 phases → the phase structure above. The six spec §16 open questions are owner inputs needed at phases 5–7, not blockers for phases 0–1.
- **Step scan:** phase 0–1 steps each carry one action with a checkable result (failing test → run → implement → run → commit); later phases are deliberately task-level pending their own step-level plans.
- **Type consistency:** interfaces produced in Tasks 0.1–1.4 (`readWorkspaces`, `openDatabase`, `applyMigrations`, `hashPassword`, `createSession`, `crossSiteProblem`, `Reply`, domain types) are the ones consumed in Task 1.5 and phases 2+.
- **Review Focus:** all five lines name their pinning task (1.5, 5.1, 3.2, 0.3, 2.1).
- **Proportion:** phases 0–1 are step-level because they are the immediate critical path; the rest is task-level by design, not omission.
