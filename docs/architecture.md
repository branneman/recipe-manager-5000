# Architecture — RM5K rewrite

The durable record of the rewrite's architecture and of the decisions made
while building it (spec §14: "decisions made while building go into the durable
doc, not only the spec"). The binding functional spec is
`docs/specs/2026-12-31-rm5k-rewrite.md`; the phase-2 implementation plan is
`docs/plans/2027-01-01-rm5k-phase-2-web-app.md`. This document records the
phase-2 (web app parity) decisions; later phases append their own sections.

**Status:** implementation complete on branch `rewrite-phase-2` (2027-01-02);
**phase close is pending** the owner manual checklist run
(`docs/manual-test.md` — desktop Firefox + mobile emulation, every item
passing) and the final whole-branch review. The legacy app under `src/` stays
intact and building until phase 7.

## Client structure (phase 2)

- **Build pipeline** (`client/build.ts`, esbuild, modeled on money's): hashed
  files directly under `assets/` (`entryNames: 'assets/[name]-[hash]'`), a
  generated `index.html` naming what it wrote, root-relative paths, and the
  pre-paint theme boot script as a separate hashed classic blocking script —
  no inline script, no `<style>`, no style attributes anywhere in the output
  (the CSP allows none). `public/favicon.ico` is copied into `client/dist`
  and linked from `index.html` (plan-author call). Dev mode rebuilds on
  change; the page is reloaded manually (no HMR dev server).
- **Router** (`client/src/router.ts`): hand-rolled History API, the spec §8.2
  paths — `/recipes`, `/recipe/:id`, `/recipe/edit/:id`, `/meal-plans`,
  `/meal-plans/:id`, `/meal-plans/edit/:id`,
  `/meal-plans/select-recipe/:planId/:day/:meal`, `/shopping-list`; `/` =
  meal plans; unknown paths render NotFound. `navigate()` = pushState plus a
  synthetic popstate. A legacy `#/…` URL is redirected to the path form at
  boot (replaceState, before the first render). Route params are not
  URL-decoded (ids are uuids and calendar dates). Param-carrying screens are
  keyed by their params in the outlet, so an id change remounts the screen.
- **Static serving & the SPA fallback** (`server/src/http/static.ts`): the
  dot rule — a last path segment **without** a dot is a client-side route and
  serves `index.html`; a segment **with** a dot is a file and a missing one is
  a 404 (serving the shell for a missing `.js` would mask a broken deploy).
  `/api` paths never fall back. **Confirmed 2027-01-02, now that
  `client/dist` exists:** every client route listed above has no dot in its
  last segment, so the fallback serves them all (machine-verified over HTTP in
  the phase-2 e2e run, including `/meal-plans/select-recipe/…/dinner`; a
  missing `/assets/nope-ABC12345.js` answers 404).
- **Shell** (`client/src/app.tsx`): the auth gate renders login vs app off the
  `me` store (single source of truth); header nav (Recipes / Meal plans /
  Shopping list, `aria-current` on the active link), theme toggle, logout;
  the toast host; the footer with the signed-in email. A non-401 boot failure
  with nothing cached shows the error with a Retry; with cached data the shell
  keeps rendering last-known data with a visible notice.
- **Screens**: recipes list/view/edit, meal-plans list/view/edit/select-recipe,
  shopping list — each with its pure logic in a `helpers.ts` tested directly in
  Node. Shared components: `Link` (real `<a href>` intercepted into
  `navigate()`), `Linkified` (shared `linkifySplit`, no
  `dangerouslySetInnerHTML`), `AddDialog` and `ConfirmDialog` (native
  `<dialog>`), `ToastHost`.

## Data layer (phase 2, spec §8.3)

- **Stores** (`client/src/data/store.ts`): a registry of per-collection stores
  `{ status, data, error, stale }`, exposed through `useCollection(name)` /
  `useDoc(name, id)` (`useSyncExternalStore` — one source of truth).
- **Boot sequence**: read the collection's snapshot from the IndexedDB cache →
  render immediately → revalidate over the network → persist the fresh
  response back to the cache.
- **SSE** (`client/src/data/events.ts`): subscribe to `/api/events` while the
  page is visible and `me` is ready; an event refetches the affected
  collection (debounced); hidden closes the stream; visible/online reopens and
  fully revalidates; a stream error routes through a debounced `me`
  revalidate (which inherits the 401 path).
- **The `request()` wrapper** (`client/src/data/index.ts`): the one edge every
  client call goes through. A **401 from any call** drops all cached user data
  (stores + IndexedDB) and rethrows — the shell renders login off the cleared
  store (global interceptor, controller ruling). An **epoch guard** discards
  responses that were in flight when the clear happened, so dropped data
  cannot resurrect.
- **Mutations**: optimistic apply + rollback + toast on failure, through the
  data layer; the client never trusts its local order for the shopping list —
  every order write sends the full id list and the SSE refetch reconciles
  (server merge semantics, spec §7.3). Recipe edits send `If-Match` with the
  **form base rev** (the row as GET returned it), never the live store rev —
  an SSE revalidate mid-edit must not hand the save a fresh rev that would
  silently overwrite a change made elsewhere; a stale save surfaces the 412
  "changed elsewhere" state with refetch + re-apply / discard + reload.
- **IndexedDB cache** (`client/src/data/idb.ts`): deliberately thin — one
  database, one object store per collection, one snapshot record each; every
  operation runs through a module-level serialization queue (a clear can never
  interleave with a read or write); `clearCached` waits through `onblocked`
  instead of rejecting; writers re-check the epoch after their write and
  clear again. No `fake-indexeddb` devDep (plan-author call): verified in the
  browser e2e runs and by the on-device spike.

## Data-layer hardening (phase 3, Task 3.5)

- **Cross-tab clear on 401/logout** (`client/src/data/cross-tab.ts` +
  `client/src/data/index.ts`, owner decision 2): a 401 or logout in one tab
  now drops the OTHER tabs' stores and IndexedDB cache too — without this, a
  401 in tab A left tab B's user data intact on a shared device.
  `BroadcastChannel('rm5k')` carries a single `{type:'clear'}` message.
  `clearAllData()` is split into the local clear (the unchanged existing
  body) plus the broadcast; the broadcast goes out FIRST, so a blocked local
  delete cannot delay the other tabs' clear. The module subscribes once at
  load: a received clear runs the local clear only — the epoch bump inside it
  invalidates the receiving tab's in-flight boots as well — and never
  re-broadcasts (no ping-pong). The channel is created lazily on first use
  and `unref?.()`-ed at creation, so Node test processes importing the data
  module do not hold the event loop open through the module-load subscription
  (browser channels have no `unref` — controller ruling, Task 3.5 review);
  the `typeof BroadcastChannel !== 'undefined'` availability guard is feature
  detection, not error swallowing — named in the ratified list under
  "Decisions record" below (controller ruling, Task 3.5).
- **The `inFlight` finally-delete race guard** (`ensureLoaded` in
  `client/src/data/index.ts`): a run's `finally` deletes its map entry only
  when the map still holds THAT run (`if (inFlight.get(name) === run)`). A
  `clearAllData` meanwhile dropped the map and a re-login `ensureLoaded` may
  have set a fresh entry under the same name; the stale run's finally must
  not delete it, or a third `ensureLoaded` would start a duplicate boot
  instead of sharing the fresh run.
- **DB_VERSION forward note** (`client/src/data/idb.ts`): the wrapper's
  `DB_VERSION` constant must be bumped whenever an object store is ever added
  (or a store's record scheme changes), with the migration path in
  `onupgradeneeded`. Today `onupgradeneeded` creates every collection's store
  idempotently (`if (!db.objectStoreNames.contains(name))`), so a version
  bump plus the new `createObjectStore` call is the whole migration — existing
  stores and their snapshots carry over untouched.

## Boot sequence (client)

1. `client/src/boot.ts` (pre-paint, classic blocking script): sets
   `data-theme` on `<html>` from localStorage; with no stored value the OS
   preference decides (`prefers-color-scheme` — plan-author call, flagged for
   owner review).
2. `redirectLegacyHash()`: a legacy `#/…` URL becomes the path form.
3. React mounts; the `me` collection boots (IDB cache → render → revalidate);
   the auth gate renders login or the shell off the store.
4. Theme sync: a server value wins and is persisted locally; the toggle
   applies optimistically and PATCHes `/api/me`, rolling back on failure.
5. Scroll restoration (below) takes over scroll handling
   (`history.scrollRestoration = 'manual'` while mounted).

## Scroll restoration (phase 2, Task 2.8)

Ported from the legacy `src/components/scroll-restoration/index.jsx` (code is
spec of record) to the hand-rolled router — `client/src/scroll-restoration.ts`
(pure, unit-tested), `client/src/use-scroll-restoration.ts` (browser edge) and
the save-on-away in `app.tsx`'s popstate handler:

- Positions are remembered **per pathname** (the legacy `getKey`), so in-app
  links restore too, not just the browser's back button.
- On navigation away, the current `scrollY` is saved under the path being left
  (before React re-renders the new screen, whose DOM swap can clamp `scrollY`).
- On arrival: a saved position is restored by a retry loop — a
  `ResizeObserver` on `<body>` re-applies `scrollTo` while the page grows
  (screens render before their data loads) until the position is reached
  (within 1 px) **or the user takes over** (`wheel`, `touchstart`,
  `pointerdown`, `keydown` — the port never overrides a user's own scroll); no
  saved position means the new screen starts at top.
- `history.scrollRestoration = 'manual'` while the app is mounted, so the
  browser's own restoration never fights the port.

**Interpretation call, flagged for owner review:** positions are kept in
memory for the app's lifetime — a full page reload starts at top. The legacy
app inherited react-router's sessionStorage persistence (a reload restored the
position); this port deliberately does not (the brief specifies back/forward
restoration; the retry-while-growing loop is retained as the safety net).
**The owner confirms the behavior in the phase summary** (plan-author call).

## Decisions record

### Owner decisions (phase-2 kickoff 2027-01-01, with amendments)

1. **Case-insensitive login email**: the server lowercases the email for
   lookup (column side too, preserving mixed-case stored rows); the CLI stores
   new users lowercased; the client trims + lowercases before sending. The
   login rate limiter keys on the canonical lowercase email.
2. **Session lifetime**: the 1-year sliding cookie is kept (phase-1
   implementation) — no change.
3. **Spike vehicle**: a throwaway debug APK on the **Nord 2T only**; the
   Fairphone (/e/OS) run is deferred and the owner accepts the /e/OS-specific
   rework risk. The spike gate **passed** on the Nord 2T (2027-01-01): SW
   precache + offline reload, IndexedDB persistence across an app kill, cookie
   survival across an app kill. Phase-6 manual checks on the Fairphone remain
   mandatory before cutover.
4. **Bundle budget gate** — the full history:
   - 2027-01-01 kickoff: initial JS ≤ 60 KB gzip, CSS ≤ 8 KB gzip.
   - 2027-01-01 evening: raised to **80 KB** JS by controller ruling (the
     measured React 19.3.1 + react-dom floor alone is 69,117 B gzip, so 60 KB
     was infeasible with the confirmed React 19 stack), **ratified by the owner
     the same evening**; CSS 8 KB unchanged.
   - 2027-01-02 ~00:50: owner **pre-authorized 96 KB** JS ahead of the
     shopping-list screen.
   - **2027-01-02 ~01:00: SUSPENDED by owner directive** (chat, verbatim):
     _"Just remove the limit for now, get it done first. Then we will optimise
     later."_ This supersedes both the 80 KB ratification and the 96 KB
     pre-authorization. The gate no longer blocks or fails the build; the
     spec §2 anti-goal about a failing budget script is temporarily suspended
     with it (spec §8.7 records the suspension). **Measurement and printing on
     every build continue unchanged** — the numbers feed the later optimisation
     pass.
   - **2027-01-02 phase-3 kickoff: RE-INSTATED as a hard gate** (owner
     decision — the later decision wins over the same-day suspension):
     **initial JS ≤ 128 KB gzip (131,072 B), CSS ≤ 8 KB gzip (8,192 B)**,
     enforced inside `buildClient` (throw on breach, after the sizes print);
     the pure `checkBudget` is back in `client/scripts/budget.ts` and the
     budget CLI exits 1 on a breach. Rationale: the measured initial JS is
     84,283 B gzip, so 128 KB leaves ~45 KB headroom while still catching
     runaway growth; phases 4–7 add almost no client JS, making this the last
     natural moment to lock the guard.
5. **Owner priority statement** (2027-01-01 ~23:30, chat): ok with a higher KB
   gzip gate **as long as quick loading is prioritised**; optimisation can
   happen later. Consistent with spec §2 (fast cold start: app shell from
   cache, data from IndexedDB, nothing waits for the network before first
   paint).

### Plan-author calls (flagged for owner review in the phase summary)

- Boot theme default with no stored value: `prefers-color-scheme`.
- A dangling `recipeId` meal value renders as a muted non-link
  "(recipe deleted)" placeholder (and a muted "Loading…" while the recipes
  collection is still loading — never a false "deleted").
- Boundary trim policy: validators reject required strings that are empty
  after trimming (400); client forms trim before sending.
- Meal-plan POST/PATCH bodies carrying a `days` field are rejected (400) with
  a pointer to the `/days` endpoints.
- Scroll restoration ported from the legacy component (see above; owner
  confirms the behavior in the phase summary).
- The IndexedDB wrapper stays thin; verified manually + by the spike; no
  `fake-indexeddb` devDep.
- `public/favicon.ico` is copied into `client/dist` and linked from
  `index.html`.

### Ratified deviation

- **Silent catches at the client's storage edges** — best-effort
  semantics (controller ruling 2027-01-02, from the Task 2.4 review,
  ratified). The ratified scope names ALL sites of this family, so the
  ratification is unambiguous (final review, disagreement 3, controller
  ruled: agree):
  - `client/src/data/idb.ts` — when IndexedDB is unavailable or blocked
    (private browsing), reads answer null and writes no-op. A cache
    failure must never break the app; absence is handled by revalidate,
    and the network remains the source of truth.
  - `client/src/app.tsx` — the theme's localStorage read
    (`readStoredTheme`) and write (`applyTheme`): a blocked storage reads
    as no stored value, and the theme still applies for the session.
  - `client/src/boot.ts` — the pre-paint theme script's localStorage
    read: a blocked storage falls back to the OS preference, as with no
    stored value.
  - `client/src/pages/recipes/helpers.ts` — the recipes list UI state's
    sessionStorage load (`loadRecipesListUiState`) and save
    (`saveRecipesListUiState`): a blocked storage reads as the defaults,
    and the state simply does not persist.
  - `client/src/data/cross-tab.ts` — the
    `typeof BroadcastChannel !== 'undefined'` availability guard (named here
    per controller ruling, Task 3.5): this is FEATURE DETECTION, not error
    swallowing — older browsers without BroadcastChannel simply get no
    cross-tab clear; the local clear is unaffected.

### Parity deviations flagged for owner review

- **Task 2.6**: "Add a day" stays **enabled on null-start plans** (the legacy
  app disabled it until a start date was set); the phase-1 API accepts days on
  a null-start plan and the list/view screens render such plans without dates.
- **Task 2.6**: meal-plan edit has an explicit **Save** button (the legacy
  app saved on blur).
- **Task 2.5**: the add flow (recipe and meal plan) **navigates to the new
  document's edit screen** — this is the legacy behavior, kept deliberately.
- **Task 2.5/2.6**: prose links inside free text (notes, source, meal text)
  are intentionally **inline below 44 px** (the inline-in-text exception to
  the touch-target rule); every standalone control keeps the ≥ 44 px floor.
- **Task 2.7**: shopping-list delete has **no confirm dialog** (legacy parity;
  spec §5.3 lists no confirm for it).
- **Task 2.7**: the shopping add flow carries the text in the add input and
  opens inline editing on the created item (the legacy app created an empty
  item first; the boundary trim policy rejects empty text).

### Measured bundle sizes at phase-2 close (2027-01-02)

Gate suspended (see decision 4) — measured and printed on every build for the
later optimisation pass: **initial JS 83,235 B gzip, CSS 1,498 B gzip**
(React 19.3.1 + react-dom floor alone: 69,117 B gzip). Reference budgets still
printed next to the measurements: 80 KB JS / 8 KB CSS.

### Measured bundle sizes at phase-3 close (2027-01-02)

Gate re-instated as a hard gate (see decision 4) and enforced inside
`buildClient`: **initial JS 84,283 B gzip, CSS 1,544 B gzip** against the
131,072 B / 8,192 B budgets — well under, so the gate passes with ~46 KB JS
headroom. The gate provably bites: with the JS budget temporarily lowered to
64 KB the production build failed loudly (exit 1, sizes printed, breach line
thrown) and passed again once restored.

## Phase 3 (PWA) outcomes (closed 2027-01-02)

- **Service worker** (Task 3.1/3.2): hand-written, no Workbox — a pure
  unit-tested core (`client/src/sw-core.ts`) plus the thin wiring edge
  (`client/src/sw.js`), bundled in a second esbuild pass with build-time
  precache injection (the dist listing minus `sw.js` and the `.map`
  sourcemaps) and a content-aware build hash (the `rm5k-<hash>` cache name;
  stable-named root files contribute their content hash). Activate deletes
  only `rm5k-`-prefixed caches; navigations are cache-first with background
  revalidate; install never `skipWaiting`.
- **Offline read mode, update banner, 426** (Task 3.3): the online-state
  module drives the visible Offline indicator, disabled mutating controls and
  the typed `OfflineError` write refusal (thrown before fetch); the update
  banner and the 426 force-update path with its once-per-session reload guard;
  SW registration gated to production builds.
- **Manifest + maskable icons** (Task 3.4): a static
  `client/src/manifest.webmanifest` copied to the dist root; maskable variants
  generated by the zero-dep PNG codec (`client/scripts/png.ts`) into
  `client/icons/`.
- **Hardening** (Task 3.5): the BroadcastChannel cross-tab clear on
  401/logout, the `inFlight` finally-delete race guard, a discriminating
  401-during-cache-write test, the DB_VERSION forward-note doc line.
- **Bundle gate re-instated** (Task 3.6, decision 4): a hard gate at 128 KB
  JS / 8 KB CSS gzip, enforced inside `buildClient`; measured 84,283 B / 1,544
  B gzip at close — under budget, and provably biting (a temporarily lowered
  budget failed the production build loudly).
- **Phase close still gated on** (owner + SDD process, not code): the owner's
  `docs/manual-test.md` pass — offline, banner, 426, installability, Nord 2T
  performance — and the final whole-branch review.

## Open items for phase 3 and later

- **Owner desktop-Firefox + mobile-emulation pass of `docs/manual-test.md`
  pending** — phase close is gated on it (every checklist item passing in
  desktop Firefox and in Firefox responsive design mode; the machine e2e
  covers headless Firefox only).
- **Scroll restoration across reloads** (owner confirm): sessionStorage
  persistence, as the legacy app had via react-router.
- **Fairphone /e/OS**: the deferred spike run and the phase-6 manual checks
  (mandatory before cutover).
- **Deferred minor findings** from the phase-2 task reviews (~30, tracked in
  the phase-2 progress ledger): they go to the final whole-branch review, not
  to individual tasks. This includes the accessibility deferrals (controller
  ruling, Task 2.8 fix round 1: the deferral stands — e.g. line-row inputs
  with `aria-label` only; the prose-link inline exception is a disclosed owner
  item in `docs/manual-test.md` §11).
