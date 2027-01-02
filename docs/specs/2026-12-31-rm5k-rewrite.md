# RM5K rewrite

**Status:** spec, 2026-12-31. Direction approved by the owner in conversation; builder check completed 2026-12-31 — its six questions are resolved in this document (five settled as marked calls, listed in section 17; one already answered by the owner's hostname relaxation). Pending the owner's review of section 17. Supersedes `RM5K-REWRITE.md`, removed 2026-12-31 by owner decision — this spec is now the sole functional record.

**Sources.** the private infra repo (the deployment contract every app on the host lives under; readable locally), the `money` repo at `../money` (the architecture precedent this rewrite follows). The original prompt `RM5K-REWRITE.md` was removed 2026-12-31 by owner decision; its content is preserved in this spec — references below to "the prompt" mean that removed file. Markers: **[owner]** = decided with the owner on 2026-12-31; **[call]** = a call made while writing this spec, listed in section 17 for review.

## 1. Intent

Recipe Manager 5000 (RM5K) is a small household app — recipes, meal plans, a shared shopping list — used by two people on two phones (OnePlus Nord 2T with OxygenOS; Fairphone with /e/OS) and in any browser. Today it is a React 18 + MUI app on GitHub Pages over Firebase Auth and the Realtime Database, with all data shared by every logged-in user.

The rewrite moves RM5K to its own backend on the existing host, as a fast PWA wrapped in an Android WebView shell. The architecture follows `money`, the other app on the same host: TypeScript run directly by Node 24, npm workspaces with a pure `shared/` core, zero third-party runtime dependencies on the server, React bundled by esbuild, a Kotlin WebView shell with no AndroidX, and deployment as a cosign-signed container image under the infra repo's app contract.

## 2. Goals, non-goals, anti-goals

**Goals**

- Feature parity with today's app (section 5), including every Firebase data quirk (section 5.2).
- Fast cold start on the Fairphone: app shell from the service-worker cache, data from IndexedDB, nothing waits for the network before first paint.
- Live updates between two devices via Server-Sent Events invalidations — this matters for the shared shopping list in the shop.
- Offline read-only v1: every screen shows last-known data with a visible indicator; mutating controls disabled.
- Deployable on the host under its app contract, with no exception and no second deployment path.
- A public repository that holds no credential or secret. (The hostname itself is public DNS and may be committed — see section 3.)

**Non-goals** (from the removed prompt §11): native UI, Play Store publishing, push notifications, multi-household/tenancy, sign-up, password reset by email, image uploads, i18n (UI stays English), analytics or any third-party request. Offline writes (a shopping-list outbox) and keep-screen-awake are optional later phases — ask first.

**Anti-goals**

- Bypassing the signed-deploy system: no systemd units, no hand-pulled images, no auto-updater, nothing that moves an image besides the host's deployer.
- Committing any credential, key or vault material to this public repo.
- Silent error suppression: every error is handled with a meaningful recovery, or shown to the user and logged. Server errors return a consistent JSON shape `{ error: { code, message } }`.
- Bundle regrowth towards the MUI/Emotion era: a budget script fails the build (section 8.7). _(Suspended 2027-01-02, re-instated the same day as a hard gate at 128 KB JS / 8 KB CSS gzip — see the §8.7 history.)_

## 3. Constraints

**The host's app contract** (private infra repo). The app is deployable on the host if and only if it:

1. Publishes one or more images to GHCR tagged both `:latest` and `:<commit-sha>`, each **signed with cosign, keyless, from its `ci.yml` on `main`**, with the annotations `commit=<sha>` and `signed_at=<epoch>`, signed _before_ `:latest` moves to it.
2. Listens on a documented container port (8080).
3. Serves a version endpoint returning the built commit SHA, which CI polls to know a deploy landed.
4. Runs its own schema migrations at container start.
5. Takes its configuration from environment variables; production values come from the host's secret store (private infra repo).
6. Serves a health endpoint the host gates container health on.
7. Is safe to restart without warning — the host's deployer restarts containers within about a minute of a signed `:latest` push.

**The one-way arrow.** This repo knows nothing about the host's infrastructure: no compose file, no reverse-proxy config, no network name, no volume name, no host path. (The host's own rule also bars the hostname; for RM5K the owner relaxed that on 2026-12-31 — the hostname is public DNS — but volume names, host paths and proxy config remain the host declaration's alone, since duplicating them here is the back-arrow the rule exists to prevent.) The host declaration for this app lives in the private infra repo and is the owner's workstream (section 11). What this repo provides instead is the contract's app-side half: the `Dockerfile`, `.dockerignore`, the CI workflow, `.env.example` documenting every variable name, and `docs/infra.md` describing all of it (money's `docs/infra.md` is the template).

**Public repo.** Verified public (`branneman/recipe-manager-5000`). Two rules of different strength. _Absolute:_ no credential, key or vault material is ever committed — the Firebase API key currently in `src/util/firebase.js` is retired at cutover (section 12), and the Android keystore lives only in a tag-restricted GitHub environment. _Ownership, not secrecy:_ the hostname is public DNS and may appear in the repo (owner, 2026-12-31: money's stricter no-hostname rule is calibrated to bank data; RM5K's data is recipes). What stays host-agnostic is the _code_ — the app reads its origin from the environment and validates requests against the received `Host` header rather than hardcoding it, so a host move touches only the private infra repo and no value is duplicated across two repos. Keyless cosign works because the repo is public; Sigstore's transparency log will publicly record repo, workflow and commit, which is fine for a public repo.

**Dependencies.** Server workspaces (`shared`, `server`) have zero third-party runtime dependencies — a test enforces it. The client's runtime dependencies are an allowlist, `react` and `react-dom`, enforced by a test that fails on anything not added on purpose. The APK holds Kotlin's standard library and nothing else: no AndroidX; every Gradle artifact is pinned in `android/gradle/verification-metadata.xml`. Development dependencies stay minimal and are added only on purpose, with the reason written down.

**Platform.** Node pinned at exactly `24.22.1` via package.json `engines` (CI reads it with `node-version-file`; `.nvmrc` matches; the Dockerfile's base image pinned by digest — also because `node:sqlite`'s API can shift between Node releases). The pin is exact, not a range: on 2027-01-01 a floating `>=24.22.1` made CI resolve to Node 26, where the legacy `stmux`/`node-pty` native build (kept until phase 2 for the old `start` script) fails to compile and `node:sqlite` may differ. Dev, CI and the digest-pinned production image now run the identical Node; version bumps are deliberate and atomic across all three. TypeScript is executed directly by Node (type stripping, no build step for anything Node runs): erasable syntax only (no `enum`, `namespace`, parameter properties), relative imports carry the `.ts` extension (`.tsx` in the client), type-only imports use `import type`, `tsc --noEmit` passes for both the root and client tsconfigs.

**Style.** Functional style: pure functions, data in → data out, side effects at the edges, the clock and other I/O passed in so tests need no mocks. Small modules, explicit names, no cleverness. No silent error handling; fail loudly and exit non-zero — on the host, exit codes are the alerting interface. ESM throughout. The existing Prettier config is kept (no semicolons, single quotes, 2 spaces, the import-sort plugin).

**Resources.** Container resource limits are declared on the host side (private infra repo, owner's workstream). This repo documents its expected memory in `docs/infra.md` so the owner can size the container; the scrypt parameters in §7.4 drive that expectation (one check at N=2¹⁷ holds 128 MiB).

## 4. Approaches considered

| Decision                | Options                                                                                                                               | Picked                                                    | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployment model        | systemd unit + reverse-proxy snippet + env file in the app repo (prompt §4.10, §5.6) vs container image under the host's app contract | **Container contract**                                    | The host runs nothing that is not a signed image from the app's own CI (§3). The prompt's ops model would bypass that signed-deploy path and create a second, unaudited deployment path.                                                                                                                                                                                                                                                                                           |
| Language                | plain JS + JSDoc (prompt §1) vs TypeScript run directly by Node 24 (money)                                                            | **TypeScript** [owner]                                    | Zero runtime cost on Node 24; `tsc --noEmit` in CI and the pre-commit hook; the house pattern.                                                                                                                                                                                                                                                                                                                                                                                     |
| Web stack               | Preact + Vite (prompt), Preact + esbuild, React + esbuild (money)                                                                     | **React + esbuild** [owner]                               | House parity, and money's `client/build.ts` pattern (hashed assets, generated `index.html`, post-build injection from esbuild's metafile) directly covers the service-worker precache injection. Consequence: the prompt's 35 KB gzip gate is recalibrated — see section 8.7.                                                                                                                                                                                                      |
| Repo layout             | separate package.json per part, no workspaces (prompt §3) vs npm workspaces + `shared/` (money)                                       | **Workspaces + shared** [owner]                           | Pure logic (validation, normalisation, ordering, date maths, linkify, migration transforms) is needed by both server and client; held once, tested once, imported by both.                                                                                                                                                                                                                                                                                                         |
| Android shell           | prompt's lighter §7 (minSdk 29, manual keystore docs, optional server-served APK) vs money's `android/` wholesale                     | **Money wholesale** [owner]                               | Proven on both target phones: pinned toolchain (`toolchain.sh`), `verification-metadata.xml`, minSdk 34 (no compat paths), self-update from GitHub releases, CI job, warnings fail the build. The prompt's server-served APK fits poorly with a read-only container image.                                                                                                                                                                                                         |
| Storage                 | JSON documents (money today), `node:sqlite` (prompt §4.2), Postgres (host precedent for other apps)                                   | **`node:sqlite`**                                         | Money's architecture names the exact measure for adopting SQLite — "the first action people take often that must save two documents together, or a check across documents that a single save cannot make." RM5K meets it repeatedly: bulk delete, order rewrite 1..n, from-recipe append, day renumbering. One embedded file in a volume; no second process to operate.                                                                                                            |
| Sessions                | stateless HMAC cookie (money) vs server-side sessions in SQLite (prompt §4.3)                                                         | **Server-side SQLite sessions** [call]                    | The prompt's sliding one-year cookie suits a phone app that should basically never log in again; the sessions table already exists; recipe data is far less sensitive than money's bank data. The cookie takes money's `__Host-` prefix and hardening.                                                                                                                                                                                                                             |
| Backups                 | app-rotated snapshots + timer + offsite sync (prompt §5.6) vs the host's volume backup + an app snapshot command                      | **Host volume backup + `rm5k backup` CLI** [call]         | The host's backup system (private infra repo, owner's workstream) already rotates, ships offsite, verifies restores and alerts for every app volume. But it tars _live_ volume files, and a live WAL-mode SQLite database tarred mid-write is not guaranteed consistent (money's JSON files are written atomically by rename, so they are). The app therefore provides a `VACUUM INTO` snapshot command that a host job runs via `docker exec` immediately before the nightly tar. |
| Origin / CSRF check     | `Origin` equal to a configured `ORIGIN` (prompt §5.4) vs `Origin` must name the received `Host` header (money's `http/origin.ts`)     | **Host-based** [call]                                     | Needs no origin configuration at all, so the code stays host-agnostic (a host move touches only the private infra repo, not this one); also validates canonical form and `Sec-Fetch-Site`.                                                                                                                                                                                                                                                                                         |
| `X-Forwarded-For` trust | trust only from loopback (prompt §5.4) vs trust unconditionally                                                                       | **Trust, because the only peer is the front door** [call] | In the container model the app's only network is internal and shared with the front door alone — any direct peer _is_ the front door. Loopback never appears; the prompt's rule was written for a host-process model.                                                                                                                                                                                                                                                              |
| Compression             | precompress at build time (prompt §5.5) vs app-side gzip per response (money's `http/compress.ts`) vs leave to the front door         | **App-side gzip** [call]                                  | Money's pattern: `node:zlib` gzip when `Accept-Encoding` allows, with `Vary: Accept-Encoding`. One place, tested, no build-time doubling of assets. The front door's own compression is left alone in the host declaration.                                                                                                                                                                                                                                                        |

## 5. What exists today (the parity target)

The feature inventory in §5.3 is the parity target (it preserves the removed prompt's §2 in full). The existing code under `src/` is the functional spec of record — read it before building each screen.

### 5.1 Today's stack

React 18 + MUI 7 + Emotion + react-router (HashRouter) + react-dnd + luxon + ramda + uuid, built with Vite, deployed to GitHub Pages under `/recipe-manager-5000/`. Firebase Auth (email/password, no sign-up UI) and Firebase Realtime Database through `react-firebase-hooks` with live subscriptions. All data shared by every logged-in user; only `theme-mode` is per user. Update check: the client compares `package.json` version with the RTDB `/version` node and blocks the UI on mismatch.

### 5.2 RTDB tree and the quirks the migration must handle

```
/version                          string, app version
/users/{uid}/theme-mode           'light' | 'dark' | null
/recipes/{id}                     { id, name, persons, time, tags[], notes, source,
                                    ingredients[{id,text,enabled}], steps[{id,text,enabled}] }
/meal-plans/{id}                  { id, name, start: 'YYYY-MM-DD' (sometimes a full ISO datetime),
                                    days: { {dayUuid}: { day: <0-based index>, breakfast?, lunch?, dinner? } } }
                                  a meal value is EITHER a recipe UUID OR free text (may contain URLs)
/shopping-list/{id}               { id, text, order, created, lastUpdated }
```

Quirks: RTDB arrays come back as objects with numeric keys and sometimes holes; `persons`/`time` are strings; tags may hold empty strings, untrimmed values or `undefined`; shopping items may lack `id` or `order`; days are keyed by uuid with a separate `day` index that gets renumbered on delete; a meal UUID may point to a deleted recipe.

### 5.3 Feature inventory (authoritative)

- Login (email + password), logout, light/dark theme toggle persisted per user.
- **Recipes list:** sorted by name; search only when the query is longer than 2 chars, case- and diacritics-insensitive on name, exact on tags; tag filter built from all tags (trimmed, deduped, sorted); multi-select with select-all and bulk delete behind a confirm; "Add recipe" dialog (name only); UI state (selection, filters, search open) persists in sessionStorage.
- **Recipe view:** persons/time/tag chips; ingredients and steps whose `enabled` toggle is persisted and shared; "Add enabled ingredients to shopping list" (appended at the end, in order); notes and source with URLs linkified.
- **Recipe edit:** name, persons, time, tags (space-separated input), add/remove ingredients and steps, notes, source; keep each line's `enabled` state when its id survives the edit.
- **Meal plans list:** "current" plans first (today within start to start + number of days), each showing today's meals; then the others sorted by name; add (name dialog); delete behind a confirm.
- **Meal plan view:** days listed with their date (start + index), breakfast/lunch/dinner; free text linkified; a recipe reference renders the recipe name, `(Np)` and optionally its ingredients, and links to the recipe.
- **Meal plan edit:** name, start date, add day, delete day (confirm, renumber remaining days), set each meal to free text or to a recipe through a search/select page (`select-recipe/:planId/:day/:meal`).
- **Shopping list:** add item (opens inline editing with focus), edit text inline, drag to reorder (touch and mouse), delete; order normalised to 1..n.
- Port the existing unit tests (`sorting.test.js`, `string.test.js`, `recipes/index.test.js` → `allTags`, `shopping-list/index.test.js` → `updateOrder`) as behaviour specs.

## 6. Target architecture

```
 Android phone                        the host (private infra repo owns this side)
┌──────────────────────────┐         ┌───────────────────────────────────────────────┐
│ RM5K.apk (Kotlin)        │  HTTPS  │ front door (TLS, HSTS)                         │
│  └ WebView ──────────────┼────────►│  └ site block (private infra repo)             │
│     loads the app origin │         │       SSE passed through unbuffered            │
│     SW: app shell cache  │◄─ SSE ──┤  └ app network (internal, front door only)     │
│     IndexedDB: data cache│         │       └ rm5k web container (this repo's image)  │
└──────────────────────────┘         │          ├ static: client/dist (+ sw.js)        │
 Any browser: the same PWA           │          ├ /api/*  JSON REST, cookie session   │
                                     │          ├ /api/events  Server-Sent Events     │
                                     │          └ node:sqlite → data volume           │
                                     └───────────────────────────────────────────────┘
```

One origin serves the web app and the API: no CORS, simple cookies, clean SW scope. The container publishes no port; the front door is the only way in; the container has no route to the internet, the host or any other container.

**Repo layout** (npm workspaces; `android/` is a Gradle project, not a workspace):

```
shared/    pure core: domain logic, validation, normalisation, ordering, date maths,
           linkify, migration transforms. No I/O; runs unchanged in Node and the browser.
server/    the API server: http/ (router, body, cookies, origin, headers, compress,
           static), db/ (open, migrations, queries), auth/, events/ (SSE hub),
           cli.ts, main.ts. Domain logic itself lives in shared/.
client/    the React PWA, bundled by esbuild through client/build.ts
android/   the WebView shell + self-update (Gradle, pinned toolchain)
scripts/   repository checks: workspaces, dependencies, image check
fixtures/  the Firebase-export fixture covering every quirk; synthetic data
docs/      durable docs flat (architecture.md, infra.md, testing.md, …);
           specs/ dated specs; plans/ implementation plans
bin/rm5k   the command the image puts on the path
Dockerfile, .dockerignore, .env.example
```

(The prompt named the client `web/`; renamed to `client/` for house consistency — [call].)

## 7. Server

### 7.1 Structure and runtime

TypeScript run directly by Node 24 — no build step. Zero third-party runtime dependencies; only built-ins: `node:http`, `node:sqlite`, `node:crypto`, `node:zlib`, `node:test`. Small modules under `server/src/`: `http/` (router, body parsing with a size limit, cookies, origin check, security headers, gzip, static files, errors), `db/` (open, migrations, queries), `auth/` (password, session, limiter), `events/` (SSE hub), `cli.ts`, `main.ts`. Money's `server/src/` is the direct model, including its `reply.ts` pattern and frozen header tables.

### 7.2 Schema

From the prompt §5.2, kept in spirit; forward-only migrations, numbered SQL in `server/src/db/migrations/`, applied at startup in a transaction (contract item 4):

```sql
users(id TEXT PK, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
      theme_mode TEXT CHECK (theme_mode IN ('light','dark')), created_at TEXT NOT NULL)
sessions(token_hash TEXT PK, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
         created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL)
recipes(id TEXT PK, name TEXT NOT NULL, persons TEXT, time_minutes TEXT, tags TEXT /*json*/,
        notes TEXT, source TEXT, ingredients TEXT /*json [{id,text,enabled}]*/,
        steps TEXT /*json*/, rev INTEGER NOT NULL, updated_at TEXT NOT NULL)
meal_plans(id TEXT PK, name TEXT NOT NULL, start_date TEXT /*YYYY-MM-DD*/,
           days TEXT /*json ordered [{id, breakfast, lunch, dinner}]*/, rev INTEGER NOT NULL, updated_at TEXT NOT NULL)
shopping_items(id TEXT PK, text TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
meta(key TEXT PK, value TEXT)   -- schema_version, global rev counter
```

- `start_date` is nullable because a plan added via the name dialog has no start until it is edited — the legacy add flow writes `{id, name}` only (`src/pages/meal-plans/index.jsx`, `handleAddDialogSubmit`; §5.3, §7.3: POST `{name}`, PATCH `{name?, startDate?}`), so `MealPlan.startDate` is `string | null` end-to-end (ruling R-1.1-1, 2027-01-01).
- Meal values become explicit: `null | { "text": "…" } | { "recipeId": "…" }`. Days become an _ordered array_; the separate `day` index goes away.
- `persons` and `time` stay text when they aren't clean integers; no data loss.
- WAL and `foreign_keys` on; `STRICT` tables.
- A global monotonically increasing `rev` (in `meta`) increments on every write and goes into the SSE events.
- Every mutation runs in a transaction, bumps `rev`, and emits its SSE event _after_ commit. The server owns all ordering and renumbering; the client never sends n separate writes for one user action.

### 7.3 API

From the prompt §5.3, kept, with two contract additions:

```
POST   /api/auth/login              {email,password} → 204 + Set-Cookie
POST   /api/auth/logout             → 204, clears session
GET    /api/me                      → {id,email,themeMode}
PATCH  /api/me                      {themeMode}

GET    /api/recipes                 → full list (dataset is small; no pagination)
GET    /api/recipes/:id
POST   /api/recipes                 {name} → 201 {recipe}
PUT    /api/recipes/:id             full replace from the edit form; If-Match: <rev> → 412 if stale
PATCH  /api/recipes/:id/ingredients/:lineId   {enabled}
PATCH  /api/recipes/:id/steps/:lineId         {enabled}
POST   /api/recipes/delete          {ids:[…]}  (bulk, one transaction)

GET    /api/meal-plans | /api/meal-plans/:id
POST   /api/meal-plans              {name}
PATCH  /api/meal-plans/:id          {name?, startDate?}
POST   /api/meal-plans/:id/days     → appends a day
DELETE /api/meal-plans/:id/days/:dayId
PUT    /api/meal-plans/:id/days/:dayId/:meal   {value: null|{text}|{recipeId}}
DELETE /api/meal-plans/:id

GET    /api/shopping-list           → items sorted by position
POST   /api/shopping-list           {text} → appended
PATCH  /api/shopping-list/:id       {text}
PUT    /api/shopping-list/order     {ids:[…]} → rewrites positions 1..n in one transaction
DELETE /api/shopping-list/:id       (renormalises positions)
POST   /api/shopping-list/from-recipe/:recipeId   → appends enabled ingredients, one transaction

GET    /api/events                  text/event-stream; heartbeat comment every 25 s; retry: hint
GET    /api/health and GET /health (alias) → {ok, version, schemaVersion}; fails closed (503) when broken
GET    /version                     → {commit} — the built commit SHA (contract item 3; CI polls it)
```

- **Order-write semantics** [call, builder check]: `PUT /api/shopping-list/order` **never deletes**. Every submitted id must exist (else `400`); submitted ids take positions 1..k in submitted order; existing items _not_ in the submission keep their previous relative order and are appended after them, at positions k+1..n. No rev precondition — a drag is a gesture and a 412 mid-drag is worse UX than a merge — but the write bumps `rev` and emits SSE, so the other client refetches and sees the merged order. The invariant holds after any sequence of add/move/delete/reorder, including reorders that omit items: positions always 1..n, no gaps, no item ever lost. Tier-2 tests cover it (section 13); the manual checklist has a two-device concurrent-reorder scenario.
- Responses carry an `X-RM5K-API: <major>` header; a client sending a lower `X-RM5K-API-Client` gets `426`. **The 426 path owns forcing the new shell** [call, builder check]: a 426 means the old client cannot work against this server at all, so the "never interrupt mid-edit" rule — which governs _optional_ updates (section 8.5) — does not apply. On 426 the client shows a blocking "Update required" state, asks the service worker to activate the waiting worker (`skipWaiting`), and reloads once on `controllerchange`; a loop guard allows one automatic reload per session, and if the reload still answers 426 the blocking state stays with a manual reload button. This replaces the RTDB `/version` check and is _additional to_ the contract's `/version` endpoint, not a replacement for it.
- Validation lives in hand-written pure functions in `shared/`; every failure returns `400` with field info.
- `/api/*` responses carry `Cache-Control: no-store`.

### 7.4 Auth & security

- Passwords: `crypto.scrypt` at money's parameters (N=2¹⁷, r=8, p=1 — one check holds 128 MiB, which drives the host-side memory sizing, section 3), per-user random salt, parameters stored in the hash string, compared with `timingSafeEqual`.
- Sessions: server-side, in the `sessions` table. Token: 32 random bytes base64url; only its SHA-256 is stored. Cookie `__Host-rm5k_session`: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000`. Expiry slides (refresh when older than 7 days) — a phone app should basically never log in again. [call: lifetime; money uses 7 days for bank data.]
- No registration endpoint. Accounts are managed through the `rm5k users` CLI (section 7.6).
- **Origin check** (money's `crossSiteProblem`, replacing the prompt's configured-`ORIGIN` comparison): every non-GET request must be `Content-Type: application/json`, carry an `Origin` header that parses in canonical form, is http(s), and **names the `Host` header received**; `Sec-Fetch-Site`, when present, must be `same-origin`. The check needs no configured origin — the code does not have to know its public hostname, which keeps a host move an infra-only change.
- **Rate limit** login in memory, per IP+email (e.g. 5 attempts per 15 min). `X-Forwarded-For` is trusted because the app's only network is internal and shared with the front door alone — any direct peer is the front door. Generic "invalid credentials" message.
- **Headers** on every response, frozen so no route can loosen them (money's `SECURITY_HEADERS`): a strict CSP (`default-src 'none'` with explicit `script-src 'self'` etc., no inline script — the pre-paint theme boot script is a separate hashed file, like money's), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, a named-feature `Permissions-Policy`, `X-Frame-Options: DENY`. **Not HSTS** — transport security is the front door's job (the host declaration, private infra repo).
- Logging: one JSON line per request to stdout (method, path, status, ms, user id; never bodies, cookies or header values), errors with stacks. A leak test asserts log lines never contain user data.

### 7.5 Static serving & caching

- Serve `client/dist`. Unknown non-`/api` paths fall back to `index.html`.
- `index.html`, `sw.js`, `manifest.webmanifest`: `Cache-Control: no-cache`. Hashed assets under `/assets/`: `public, max-age=31536000, immutable`.
- Gzip app-side per response when `Accept-Encoding` allows, with `Vary: Accept-Encoding` (money's `http/compress.ts`). [call]

### 7.6 CLI commands (the image's `bin/rm5k`)

- `rm5k serve` — the web container's command (infra's declaration).
- `rm5k users add|passwd|list|remove <email>` — account management; `add`/`passwd` prompt for the password with no echo. Run inside the container via `docker exec`; the host-specific commands are documented in the infra repo, not here.
- `rm5k import-firebase --export <path> [--dry-run] [--replace] [--map-uid <firebaseUid>=<email> …]` — section 12.
- `rm5k backup` — `VACUUM INTO` a consistent snapshot **under a fixed name** (`backup.db`) in the data directory, written to a temporary name and renamed into place, safe while the server runs; an infra job runs it immediately before the nightly volume tar (section 11). Fixed name, not timestamped [call, builder check]: the volume then holds exactly one consistent snapshot beside the live database (constant ~2× disk, documented in `docs/infra.md`), every nightly tar contains that one snapshot, and retention is infra's tar-archive rotation — nothing inside the volume ever accumulates. Restore: stop the container, replace the live database with `backup.db` (or point `DB_PATH` at it), start; migrations run at start as always.
- Configuration from env (`PORT`, `DB_PATH`, `STATIC_DIR`, `NODE_ENV`, `REVISION`), names documented in `.env.example`; production values from infra's vault. The server refuses to start when a required directory is missing or unwritable, and says which — a missing mount must be an error on every run, never a silently created empty database.

## 8. Web client

### 8.1 Stack

React 19 + `react-dom`, the only runtime dependencies (allowlist test-enforced). JSX/TSX bundled by **esbuild** through `client/build.ts`, modeled on money's: hashed files under `assets/`, root-relative paths, a generated `index.html` that names what it wrote, no inline script or style (the CSP allows neither), and a classic blocking pre-paint boot script that sets `data-theme` on `<html>` from localStorage before first paint. The same build script injects the service-worker precache list and build hash from esbuild's metafile (section 8.5). Dev mode: rebuild on change, reload the page manually — no HMR dev server (money's `npm run dev` pattern).

### 8.2 Routing

Hand-rolled router of about 60 lines, History API, the same paths as today: `/recipes`, `/recipe/:id`, `/recipe/edit/:id`, `/meal-plans`, `/meal-plans/:id`, `/meal-plans/edit/:id`, `/meal-plans/select-recipe/:id/:day/:meal`, `/shopping-list`; `/` = meal plans. On boot, redirect legacy `#/…` URLs to the path form. The server's SPA fallback serves `index.html` for unknown non-`/api` paths.

### 8.3 Data layer

- `client/src/data/`: a small store per collection, `{ status, data, error, stale }`, exposed through `useCollection(name)` / `useDoc(name, id)` hooks.
- **Boot sequence:** read cached collections from IndexedDB (a hand-written wrapper of about 50 lines), render immediately, then `fetch` fresh data and swap it in; persist each successful response back to IndexedDB.
- Subscribe to `/api/events` while the page is visible; on an event, refetch the affected collection (debounced). Close the stream when hidden; on becoming visible or back online, reopen and do a full revalidate.
- Mutations through one `api()` helper that throws typed errors. Optimistic updates only where trivial and safe (toggles, shopping-list reorder/text), with rollback plus a toast on failure. A `401` from any call drops cached user data and shows the login screen.
- All pure logic — search/normalise, `allTags`, current-meal-plan detection, ordering, linkify splitting, date maths, validation — lives in `shared/`, importable by both client and server, tested by `node --test` directly.
- **Dates:** meal-plan dates are calendar dates (`YYYY-MM-DD`) in the user's local time zone; date arithmetic on those strings through UTC-midnight `Date` maths so DST cannot cause off-by-one errors; format with `Intl.DateTimeFormat`.

### 8.4 Feature parity

Every feature in section 5.3, including: recipes list search/tag-filter/multi-select/bulk-delete with sessionStorage-persisted UI state; recipe view with persisted shared `enabled` toggles and "add enabled ingredients to shopping list"; recipe edit preserving line `enabled` state by id; meal plans current-first ordering with today's meals; meal plan view with linkified free text and recipe references rendering name, `(Np)` and optional ingredients; meal plan edit with day add/delete (renumber) and the select-recipe page; shopping list with inline add/edit, drag to reorder and delete.

### 8.5 Service worker (hand-written, no Workbox)

- `client/src/sw.js` built to `/sw.js` with scope `/` by `client/build.ts`, which injects the precache list (from esbuild's metafile) plus a build hash that becomes the cache name.
- **Install:** precache the app shell. **Activate:** delete old caches.
- **Navigations:** serve cached `index.html` immediately (cache-first) — the key to instant launch; revalidate the shell in the background.
- **Hashed assets:** cache-first. **`/api/*`: never cached by the SW** — the data layer owns data caching. SSE always goes straight to the network.
- **Updates:** a waiting new SW shows a non-blocking "New version available, reload" banner; applied automatically on the next cold start; never interrupts someone mid-edit. (The exception is the `426` path, section 7.3: an incompatible client forces the new shell, with a loop guard.)
- `manifest.webmanifest`: name, short_name `RM5K`, `display: standalone`, theme/background `#f3eed9`, maskable 192/512 icons (reuse the existing PNGs, add a maskable variant), `start_url: /`, `scope: /`.

### 8.6 Offline, theme, accessibility, drag & drop

- **Offline v1: read-only.** Last-known data on every screen with a visible "offline" indicator; mutating controls disabled while offline. Offline writes are an optional later phase (ask first).
- **Theme:** `data-theme` on `<html>` set pre-paint by the boot script from localStorage; the server value syncs afterwards; toggle persists per user (`PATCH /api/me`). Brand colour `#f3eed9` and the existing logo kept. Mobile-first layout, max width ~600 px. System font stack; no web fonts.
- **Accessibility:** real `<button>`s with `aria-label` instead of tooltip-only icons, `<dialog>` for confirms, visible focus states, touch targets ≥ 44 px.
- **Shopping-list drag & drop:** pointer events with a drag handle per row (no long-press ambiguity with scrolling), auto-scrolling near edges, and an accessible fallback (move up/down buttons in edit mode). On drop, `PUT /api/shopping-list/order` with the full id list.
- **Login form:** `autocomplete="username"` / `autocomplete="current-password"` and real labels, so Proton Pass fills it in browsers and in the WebView (money's finding).

### 8.7 Bundle budget

A zero-dep post-build script fails the build on budget breach. The prompt's gate (initial JS ≤ 35 KB gzip) was set for Preact; with React it is recalibrated. **Proposal [call, owner confirms]:** initial JS ≤ 60 KB gzip, CSS ≤ 8 KB gzip, no web fonts — and the script prints the measured sizes on every build so the gate can be tightened once real numbers exist. **Amended 2027-01-01** (controller ruling, ratified by the owner the same evening): the initial-JS gate is **80 KB gzip** — the measured React 19.3.1 + react-dom floor alone is 69,117 B gzip, so 60 KB was infeasible with the confirmed React 19 stack; CSS stays 8 KB gzip; sizes print on every build so the gate can be tightened once real screens exist. Icons: a small inline-SVG icon module covering only the icons actually used.

**Suspended 2027-01-02 (owner directive, chat, verbatim):** "Just remove the limit for now, get it done first. Then we will optimise later." The correct sequence: the 80 KB gate above was **ratified 2027-01-01** (it was never a pre-authorization); the owner then **pre-authorized 96 KB** on 2027-01-02 ahead of the shopping-list screen; and this directive then **removed the limit entirely** — it supersedes both the 80 KB ratification and the 96 KB pre-authorization: the gate no longer fails the build (the §2 anti-goal about a failing budget script is temporarily suspended with it). **Measurement and printing on every build continue unchanged** — the measured sizes are the input to the later optimisation pass, which will re-tighten the gate once real numbers exist.

**Re-instated 2027-01-02 (phase-3 kickoff owner decision — the later decision wins over the same-day suspension):** the gate is back as a **hard gate: initial JS ≤ 128 KB gzip (131,072 B), CSS ≤ 8 KB gzip (8,192 B)**. Rationale: the measured initial JS at phase-3 close is 84,283 B gzip (the React 19 floor alone is 69,117 B), so 128 KB leaves ~45 KB headroom while still catching runaway growth; phases 4–7 add almost no client JS, making this the last natural moment to lock the guard. The pure `checkBudget` function is back in `client/scripts/budget.ts`; the gate is enforced inside `buildClient` (the build fails on breach, after the sizes print); the budget CLI exits 1 on a breach; size measurement and printing on every build stay. This supersedes the suspension above, which itself superseded the 80 KB ratification and the 96 KB pre-authorization.

## 9. Android shell (`android/`) — money's approach, wholesale [owner]

- **In the APK: Kotlin's standard library, and nothing else.** No AndroidX. `minSdk 34` (money's shell already runs on both target phones; the platform then has every API used, predictive back included), `targetSdk` = latest stable. Gradle wrapper with `distributionSha256Sum`; every artifact pinned in `gradle/verification-metadata.xml`.
- **Toolchain:** `android/toolchain.sh` fetches the repo's own Temurin 21 JDK and SDK packages at pinned versions with SHA-256 checks (deliberately not `sdkmanager`, which downloads itself unpinned and sends metrics); `. android/loadenv.bash` puts them on PATH. Nothing system-wide; Android Studio not needed.
- **`applicationId`:** domain-free — proposal `io.github.branneman.rm5k` [call, owner confirms], debug build `.debug` so both install side by side. Permanent: changing it makes a new app and logs everyone out.
- **Structure:** one `MainActivity`, a `Web` class (the WebView and its client), and `update/` (`UpdatePolicy`, `Updates`, `InstallReceiver`) modeled on money's.
- **Base URL:** a Gradle property with a committed default (the hostname is public DNS, so this is not a secret), overridable at build time; the release workflow may still inject it from the tag-restricted GitHub environment if preferred. Debug builds load `http://localhost:8080` via `adb reverse`; cleartext allowed to localhost in debug only.
- **WebView setup:** JavaScript, DOM storage and database on; third-party cookies off; `CookieManager` persists cookies with `flush()` in `onPause`; `setWebContentsDebuggingEnabled(BuildConfig.DEBUG)`; default cache mode (the SW handles caching); background colour matches the theme so there is no white flash.
- **Splash:** the Android 12+ system splash with the RM5K icon and brand background, kept via the platform `OnPreDrawListener` pattern until `onPageCommitVisible` or 1.5 s, whichever comes first.
- **Navigation policy:** only the app origin loads inside the WebView; any other URL — including `target="_blank"` recipe sources and linkified meal text — opens in the user's default browser via `Intent.ACTION_VIEW`. Test both same-window and new-window paths.
- **Back:** WebView history when possible, otherwise finish; predictive back (`OnBackInvokedCallback`).
- **Lifecycle:** handle config changes without recreating the WebView (or `saveState`/`restoreState`); call `onResume`/`onPause` on the WebView.
- **First-launch-offline fallback:** if the main frame fails and there is no SW-controlled page yet, show a bundled local `offline.html` with a Retry button.
- **Self-update from GitHub releases** (money's mechanism, replacing the prompt's optional server-served APK): at launch and on returning to the front after 4 h, read `android-manifest.json` from the latest release (`versionCode`, `versionName`, `apkUrl`, `sha256`), refuse anything unexpected; download to cache with the SHA-256 checked as it is written; verify the APK's signing certificate is the running app's; install on background through a `PackageInstaller` session. Failures message once per version and step and retry at the next check.
- **Release:** tag `android-vX.Y.Z` on `main`; `.github/workflows/android-release.yml` (refusing tags not on `main` or not matching the pattern; versionCode = X·10000 + Y·100 + Z, always rising) runs tests and lint, builds and signs the APK, writes the manifest, publishes both as a GitHub release. The keystore lives in the `android-release` GitHub environment (secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `RM5K_BASE_URL`), restricted to `android-v*` tags; the key is generated once outside the repo and backed up twice — losing it means no update can ever be installed over the app again.
- **Build hygiene:** lint's and the Kotlin compiler's warnings fail the build; CI runs `./gradlew test lint assembleDebug` on every push (the `android` job, using `toolchain.sh`).
- **Nice-to-have after parity** (ask first): keep the screen awake while a recipe is open — `navigator.wakeLock` if the WebView supports it, otherwise a minimal `addJavascriptInterface` bridge exposed only to the app origin.
- **Manual checks on both phones** (money's list, adapted): fresh install → log in → force-stop → still logged in; rotation and app-switching do not reload the page; back steps through screens; external links open in the default browser; aeroplane mode shows the offline fallback/error view; Proton Pass fills the login; an update installs silently and opens still logged in.

## 10. Image, CI and the deploy path

### 10.1 Dockerfile (modeled on money's)

Two stages, both from `node:24.22.1-slim` **pinned by digest**:

- **Stage 1 builds the client** with dev tools installed (`npm ci --ignore-scripts`), copies `shared/` + `client/`, runs the esbuild build. Nothing of this stage ships but `client/dist/`.
- **Stage 2 is the image:** copies `shared/` and `server/` source (Node runs the TypeScript directly — no build), `npm ci --omit=dev --ignore-scripts` for exactly those workspaces (nothing third-party is installed; a check fails if anything else appears in `node_modules`), `bin/rm5k` on PATH, creates `/data` and `/app-data` owned by `node` (uid 1000 — asserted host-side; `/app-data` mode 0700), takes the built client read-only and root-owned, sets `PORT=8080` (`EXPOSE`), `REVISION` from the build arg (also the OCI revision label), `USER node`, `STOPSIGNAL SIGKILL` (nothing in the container answers a signal; SQLite transactions make a kill safe), and idles with `CMD ["sleep", "infinity"]` — the host declares what the container runs (`rm5k serve`).

`.dockerignore` refuses everything and admits only what the build needs, so fixtures, `tmp/`, `.env` files and local `client/dist` never reach the image.

### 10.2 `scripts/check-image.sh` (modeled on money's)

Builds nothing; runs the built image with `--pull=never --network none` (proving it needs no network and never pulls a stranger's image) and asserts: the CLI's usage line and non-zero exit on a mistyped command; `/health` and `/version` answer; the uid is 1000; no third-party `node_modules`; the server refuses to start with a missing data directory. CI runs it on every push and pull request (the `image` job), so a Dockerfile that no longer builds is found on the branch.

### 10.3 `.github/workflows/ci.yml` (modeled on money's)

- `static-analysis`: checkout (pinned by SHA, `persist-credentials: false`), setup-node reading `engines`, `npm ci`, typecheck, lint, format check.
- `tests`: `npm test` (TZ-pinned, section 13).
- `image`: docker build with `REVISION=$GITHUB_SHA` + `scripts/check-image.sh`.
- `android`: `android/toolchain.sh`, then `./gradlew test lint assembleDebug`.
- `publish` (main only, needs all of the above, `packages: write` + `id-token: write`, concurrency group `publish`): rebuilds the image (a job that runs a branch's Dockerfile never holds a token that can write packages), checks it, pushes `:<commit-sha>` first, **cosign-signs the digest keyless** with annotations `commit` and `signed_at` (cosign pinned, installer action pinned by SHA), and only then moves `:latest` — and only if `main`'s head still equals the commit (read back from the remote), so an older commit's publish cannot take the tag back. `:latest` never names an unsigned image, not even for a few seconds.

This workflow is what makes the app deployable at all: the host's deployer verifies the signature identity `…/.github/workflows/ci.yml@refs/heads/main` before running anything (contract item 1).

### 10.4 `docs/infra.md`

This repo's description of its hosting half, modeled on money's: the image, the command, the port, the env vars (names only), the directories, the health/version endpoints, the memory expectation (scrypt-driven), the backup snapshot command, and the explicit statement of the one-way arrow. No volume names or host paths — those are the host declaration's, and duplicating them here is the back-arrow the arrow exists to prevent. The hostname itself may be named (public DNS).

## 11. Backup and the host declaration (the owner's)

**This repo provides:** `rm5k backup` — `VACUUM INTO` a fixed-name snapshot into the data directory, consistent while the server runs (section 7.6); `/health` that fails closed; `/version`; the memory expectation documented in `docs/infra.md`.

**The host declaration** (owner's workstream in the private infra repo; production runs, secrets and SSH are never done by an agent):

- The owner declares the app there — stack definition, front-door route, app network, volumes, secrets, backup and alerting jobs — modeled on the host's other apps. The app-side inputs that declaration needs from this repo: the image (`ghcr.io/branneman/recipe-manager-5000`, signed per §10.3), the command (`rm5k serve`), the port (8080), the env var names (`.env.example`), the data directory, the health endpoint, and the memory expectation (`docs/infra.md`).
- Backups: the host's backup system tars the data volume nightly; a host job runs `docker exec … rm5k backup` immediately before the tar so it sees the consistent fixed-name snapshot (section 7.6). Retention, offsite copies, restore verification and alerting are the host's.
- **Scheduling note:** exposing the app edits the front door's configuration, which briefly interrupts every site on the host — the owner schedules this per the private runbook.
- **Restore:** stop the container, replace the live database with the fixed-name `backup.db` snapshot (section 7.6) or a volume restore, start again; migrations run at start as always. Documented in the private runbook.
- **Go-live is two steps** [call, builder check]: (1) at phase 4 the owner declares the stack **without** a front-door route — the container runs and redeploys on every push to `main` (intended: it exercises the deploy path) but is **not publicly reachable**; the owner smoke-tests through `docker exec` health checks or a loopback-published port over an SSH tunnel (money's staging pattern). (2) At phase 7, after the production import, the owner adds the front-door route and app network — the change that briefly interrupts all sites, scheduled per the runbook — smoke-tests through the front door, and only then flips the GitHub Pages page. During the production import the owner holds the stack's deploys (host command, private runbook) so no push redeploys mid-import (money's pattern around `import --write`).

## 12. Migration from Firebase

## 12. Migration from Firebase

1. `rm5k import-firebase --export <path> [--dry-run] [--replace] [--map-uid <firebaseUid>=<email> …]`, run inside the container via `docker exec` with the export file placed in a host directory mounted read-only (money's import pattern; the host-specific commands live in the private infra repo's runbook).
   - Pure transform functions (`firebase → domain rows`) live in `shared/` and are unit-tested against `fixtures/` covering **every quirk in section 5.2**. Writes happen in one transaction.
   - Normalise: arrays-as-objects into real arrays (dropping holes); tags trimmed, deduped, empties removed; `start` → `YYYY-MM-DD`; days ordered by their `day` index; meal UUIDs matching a recipe → `{recipeId}`, any other non-empty value → `{text}`; shopping items without an id dropped (and reported); positions renormalised by (order, created).
   - Print a report: counts per collection in and out, every dropped or coerced value, dangling recipe references. A non-zero exit code means unexpected shapes — on the host, exit codes are the alerting interface.
   - Re-runnable: refuses to touch a non-empty database unless `--replace` is given.
2. Users created with `rm5k users add <email>` (prompts for a password, no echo); theme mode imported through `--map-uid`. Firebase password hashes are not migrated; users get new passwords.
3. Cutover checklist in `docs/cutover.md` (host-specific commands in the private infra repo's runbook): owner holds the stack's deploys (host command) → set the RTDB rules to read-only → final export → import → verify the report against the Firebase console counts → owner applies go-live step 2 (section 11) → smoke test through the front door → release the hold → replace the GitHub Pages site with a static "RM5K has moved" page linking to the new origin (published from this repo via the existing gh-pages flow; it may name the origin — public DNS, owner 2026-12-31) → delete the Firebase project after a 2-week grace period, which also retires the API key committed in `src/util/firebase.js`.

## 13. Testing

- **Runner:** `node --test` via `npm test`, with **`TZ=Europe/Amsterdam` pinned** (money's pattern; the household's time zone) — RM5K is date-heavy and its date maths is DST-sensitive, so the suite must not run in the machine's local zone. Consider a second TZ pass for the date modules. The clock is injected everywhere (fakes, not mocks).
- **Tier 1 — pure functions:** every function in `shared/` unit-tested, written first. Port all existing Vitest cases unchanged in behaviour (sorting, string, `allTags`, `updateOrder`), plus the migration fixture covering every quirk in section 5.2.
- **Tier 2 — the real server over HTTP:** start the actual server on `127.0.0.1` on an ephemeral port against a temporary database. Cover login/logout/session expiry, the origin/CSRF rejection, every endpoint's happy path and main error paths (400/401/404/412/426), ordering invariants (positions always 1..n with no gaps and no item lost after any sequence of add/move/delete/reorder, including reorders that omit items — section 7.3), SSE delivering an event after a mutation, security headers on every response, static serving and the SPA fallback, gzip with `Vary`.
- **Repository tests:** the dependency allowlist (server workspaces zero third-party runtime deps; client allowlist), the workspace link check (a worktree without its own `npm ci` resolves workspaces into the main checkout — turn that silence into an error), fixture freshness, and the log leak test.
- **No browser E2E framework.** `docs/manual-test.md` instead: every feature in section 5.3, plus the offline, update-banner and two-device live-sync scenarios, plus the Android checks in section 9.
- **Performance check** (documented, run manually): on the Nord 2T, cold launch from the launcher with SW and data cached — target real content visible ≤ 500 ms from the moment the splash ends, no white flash. Recalibrate once React's real numbers exist.
- One root `npm test` runs everything that runs in Node; the pre-commit hook runs typecheck, lint, format check and tests on the whole repo and is never bypassed with `--no-verify`.

## 14. Working conventions (adopted from money)

- Anything beyond a small change is done in a **git worktree**; `npm ci` in it first thing. The main checkout stays on `main`.
- **Rebase + fast-forward only; never a merge commit.** Before integrating: rebase onto `main`, ff-merge locally, run the full suite on the merged `main`, and only then push. Never push a branch straight onto the remote `main`.
- **After a push, watch the run** (`gh run watch <id> --exit-status`); on failure, read the failed log. A red run left unwatched is worse than a red run.
- **Conventional commits:** `type(scope): message` (types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`, `ci`, `security`; scope is the workspace or component).
- **Docs:** durable docs live flat in `docs/`, named for what they are, never dated; feature specs live in `docs/specs/YYYY-MM-DD-<slug>.md` (dated, historical once shipped); a spec's plan sits in `docs/plans/` under the same name. Decisions made while building go into the durable doc, not only the spec. Never use `superpowers` in a folder name.
- Squash a small slice into one commit; keep a large slice's history (past ~a thousand lines, `git log --oneline main..<branch>` is the review surface).

## 15. Phases

Each phase ends with all tests green, committed on its branch, and a short summary: what was built, test results, deviations from this spec, open questions.

0. **Foundations.** Workspaces (`shared`, `server`, `client`), TS configs (root + client), tooling (eslint, prettier with the existing import-sort config), `shared/` pure modules with the ported behaviour tests, repository checks (workspaces, dependencies), `npm test` with TZ pinned, the pre-commit hook, CI's `static-analysis` + `tests` jobs. _Done when_ CI is green on a push. (The repo's working conventions live in `AGENTS.md` at the root, added 2026-12-31.)
1. **Server foundation.** Schema, migrations, auth, the full API, SSE, security headers, origin check, static serving, gzip, `/health` + `/version`, the CLI skeleton, tier-2 tests. _Done when_ all server tests pass and the curl scenarios in `docs/` work against a local server.
2. **Web app parity.** _Starts with an on-device spike_ [call, builder check]: money's client has no service worker and no IndexedDB, so RM5K's boot design (sections 8.3, 8.5) rests on an unverified assumption. Before building the data layer on it, load a minimal page with a hand-written SW, IndexedDB and a cookie in the **system WebView of both target phones** (dev server over `adb reverse`) and verify: precache + offline reload, IndexedDB persistence across an app kill, cookie survival across an app kill. If either WebView misbehaves, stop and revisit the boot design with the owner before building further. Then: the React client against the API — every feature in section 5.3; Firebase, MUI and the other dropped libraries gone from `client/`; the budget script passing. _Done when_ the spike passed on both phones and the manual checklist passes in desktop Firefox and mobile emulation.
3. **PWA.** SW with build-time precache injection, IndexedDB cache, offline read mode, update banner, manifest. _Done when_ the app launches offline with last-known data and a new deploy shows the update banner.
4. **Image & deploy path.** `Dockerfile`, `.dockerignore`, `scripts/check-image.sh`, CI's `image` + `publish` jobs with cosign signing; first signed image on GHCR; `docs/infra.md`. _Done when_ `check-image.sh` passes locally and in CI, and a signed `:latest` exists. The owner then declares the app in the private infra repo **without public exposure** (section 11, go-live step 1): it deploys itself on the next push to `main` but stays unreachable from outside until phase 7.
5. **Migration tooling.** `import-firebase` with the quirk fixture and report, `users` CLI, `backup` CLI. _Done when_ the fixture test passes and a dry run against the real export (owner-provided, never committed) reports zero unexpected shapes.
6. **Android shell.** Toolchain, WebView shell, self-update, release workflow; manual checks on both phones. _Done when_ the release APK installs, launches to content with no white flash, survives being killed without logging out, opens external links in the default browser, and self-updates.
7. **Cutover.** Owner holds the stack's deploys (host command), runs the production import, then applies go-live step 2 (section 11): the front-door route + app network, scheduled per the owner's runbook; smoke test through the front door; release the hold; GitHub Pages "moved" page; after the grace period, delete the Firebase project; delete the old `src/`, `cra.md`, the gh-pages deploy and the Firebase dependencies; rewrite `readme.md`. _Done when_ the old app is gone and the new one is the only path.
8. **Optional, ask first.** Offline shopping-list outbox (queued edits replayed in order, last-write-wins conflicts surfaced in a toast); keep-screen-awake.

## 16. Open questions for the owner

1. **Users:** which email accounts exist, and the Firebase uid of each (for `--map-uid`)? Needed at phase 5/7, not before.
2. **Origin:** the public hostname (example: `https://rm5k.bran.name`). Needed for the host declaration, the APK build property and the cutover page; may be committed — only credentials stay out of the repo.
3. **`applicationId`:** proposal `io.github.branneman.rm5k` — confirm or replace (permanent once installed).
4. **Bundle gate:** **Resolved 2027-01-01** — confirmed, then recalibrated to 80 KB gzip initial JS (CSS 8 KB gzip); see the §8.7 amendment. Suspended 2027-01-02 by owner directive, then **re-instated the same day (phase-3 kickoff owner decision — the later decision wins) as a hard gate at 128 KB JS / 8 KB CSS gzip — see the §8.7 reinstatement note: the gate IS enforced** (inside `buildClient`; sizes print on every build).
5. **Session lifetime:** section 7.4's one-year sliding cookie — confirm, or match money's 7 days.

## 17. Calls made while writing this spec (for review)

- Server-side SQLite sessions over money's stateless cookie; `__Host-` cookie prefix; one-year sliding expiry (section 4, 7.4).
- Host-based origin check and unconditional `X-Forwarded-For` trust, with the reasons (section 4, 7.4).
- App-side gzip over build-time precompression (section 4, 7.5).
- Host volume backup + `rm5k backup` snapshot command over the prompt's app-rotated snapshots (section 4, 11).
- Client directory named `client/` not `web/` (section 6).
- scrypt at money's parameters N=2¹⁷, r=8, p=1 (section 7.4).
- Bundle gate recalibrated for React, proposal ≤ 60 KB gzip (section 8.7).
- `applicationId` proposal `io.github.branneman.rm5k` (section 9).
- Phase order restructured around the deploy path: image & CI as phase 4, before migration tooling and Android (section 15).
- Working conventions adopted from money wholesale (section 14).
- Builder-check resolutions, 2026-12-31: order-write merge semantics, never delete (section 7.3); the 426 path owns forcing the new shell, with a loop guard (sections 7.3, 8.5); fixed-name backup snapshot, retention is the tar rotation (sections 7.6, 11); two-step host go-live — declared unexposed at phase 4, exposed at phase 7 after the import, hold during the import (sections 11, 15); on-device SW/IndexedDB spike gates phase 2 (section 15). The sixth builder question (moved-page vs hostname rule) was already answered by the owner's hostname relaxation.
