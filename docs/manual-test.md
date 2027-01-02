# Manual test checklist — web client (phases 2–3)

The web client has no browser e2e framework (spec §13): this checklist is the
verification surface for every spec §5.3 feature, plus the live-sync, conflict
and edge-case scenarios, the accessibility pass, scroll restoration, a
mobile-emulation pass and the real-device checks machine e2e cannot cover.

## Setup (run once before any checklist item)

Owner request, phase-3 kickoff: an explicit runbook — the terminal tabs, the
exact commands per tab, and the actions to perform before any checklist item
can be run. Every command runs under Node 24.22.1 exactly, from the repo root:

```
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24.22.1
```

**Tab 1 — the server.** First time only (fresh checkout):

```
npm ci
DB_PATH=/tmp/rm5k-manual.db ./bin/rm5k users add <email>  # prompts for the password, no echo
```

Then, every run:

```
PORT=8080 DB_PATH=/tmp/rm5k-manual.db STATIC_DIR=client/dist REVISION=dev node server/src/main.ts
```

**Tab 2 — the client build.** A PRODUCTION build — the only mode with a
service worker (see the dev-mode note in section 15):

```
npm run build:client          # builds client/dist, sw.js included; sizes print
```

Re-run after every client change. (`npm run dev:client` — watch mode — is for
UI iteration only: it emits NO `sw.js` and the app registers no service
worker.)

Two phase-3-close notes on the build:

- **The bundle gate is re-instated as a hard gate** (owner decision
  2027-01-02): `npm run build:client` FAILS (exit 1) when the initial JS
  exceeds 128 KB gzip (131,072 B) or the CSS 8 KB gzip (8,192 B) — the
  measured sizes print before the failure. ✅ MACHINE-UNIT: `checkBudget` and
  the CLI exit codes are covered by `client/scripts/budget.test.ts`; the real
  build passing the gate by `client/build.test.ts`.
- **Editing the manifest or the icons during a WATCH build: RESTART the
  watch.** Watch mode copies the root files (`manifest.webmanifest`, the
  icons, the favicon) only once, so the dev dist serves stale copies until
  restart (from the Task 3.4 review). Production builds re-copy every build;
  dev mode has no SW.

**Tab 3 — spare.** Kept free for the 426 simulation (section 15d): bump
`API_MAJOR` in `server/src/server.ts` locally, restart the tab-1 server from
this tab, and revert the bump afterwards.

**Before any checklist item can be run:**

1. Open `http://localhost:8080` and log in with the tab-1 account.
2. In devtools → Application → Service Workers, confirm the SW is
   **activated and controlling** the page (production build only).
3. Wait for the precache to complete (Application → Cache Storage shows the
   `rm5k-<hash>` cache filled with the dist listing).
4. Reload once, so the page is SW-controlled from the start.

Run the whole checklist in desktop Firefox and in mobile emulation (Firefox
responsive design mode, a phone-sized viewport).

**Status tags.**

- ✅ **MACHINE-E2E** — verified end to end by the throwaway BiDi scripts in
  `tmp/` (headless Firefox, WebDriver BiDi, real server, real CLI-created
  user): `verify-task-2.3.mjs` (22 checks), `verify-task-2.4.mjs` (41),
  `verify-task-2.5-shell.mjs` (6), `verify-task-2.5.mjs` (48),
  `verify-task-2.6.mjs` (63), `verify-task-2.7.mjs` (44),
  `verify-task-2.8.mjs` (37). All passed on the phase-2 head commit.
- ✅ **MACHINE-UNIT** — verified by the automated `node --test` suite
  (`npm test`, TZ-pinned; `npm run test:second-tz` for the shared date maths).
- 🔲 **MANUAL** — not machine-verifiable; the owner runs this item.

The machine tags record what the implementer verified; the brief still
requires the owner to run every item in desktop Firefox + mobile emulation.
Headless e2e cannot cover real focus/blur, real touch input or real device
WebView behavior — those items are tagged 🔲 MANUAL.

## 1. Login, logout, theme (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.3) Log in with email + password → the app shell
      renders; the footer shows the signed-in email.
- [ ] ✅ MACHINE-E2E (2.3) Wrong password → "Invalid credentials", no shell.
- [ ] ✅ MACHINE-E2E (2.3) A differently-cased email logs in (case-insensitive
      login, owner decision 2027-01-01); the client trims + lowercases the input.
- [ ] ✅ MACHINE-E2E (2.3) The login inputs have real `<label>`s and
      `autocomplete="username"` / `"current-password"` (Proton Pass fills them).
      🔲 MANUAL: confirm Proton Pass actually fills the form in desktop Firefox
      and in the WebView (machine e2e cannot drive a password manager).
- [ ] ✅ MACHINE-E2E (2.3) Log out → the login screen returns.
- [ ] ✅ MACHINE-E2E (2.3, 2.5-shell) A failed logout shows a banner and keeps
      the shell; a later successful login clears the stale banner.
- [ ] ✅ MACHINE-E2E (2.3) The theme toggle flips `data-theme`, persists to
      localStorage, PATCHes `/api/me`, and survives a reload (server value wins).
- [ ] ✅ MACHINE-E2E (2.3) The session cookie survives a reload (still logged
      in). 🔲 MANUAL (real device): force-stop the WebView app and reopen — still
      logged in (the Task 2.1 spike verified this on the Nord 2T; re-verify with
      the real client in phase 6).
- [ ] ✅ MACHINE-E2E (2.3) A legacy `/#/recipes` URL redirects to `/recipes`
      (replaceState, no extra history entry).
- [ ] ✅ MACHINE-E2E (2.3) An unknown path renders the NotFound screen with a
      working "Go to meal plans" link.

## 2. Recipes list (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.5) Recipes render sorted by name, with persons `(Np)`
      and time columns.
- [ ] ✅ MACHINE-E2E (2.5) Search: a 1–2 char query shows the "keep typing"
      hint and matches nothing; a 3+ char query filters case-insensitively on
      name. ✅ MACHINE-UNIT: the diacritics-insensitive normalisation and the
      exact-on-tags match live in the shared search, unit-tested.
- [ ] ✅ MACHINE-E2E (2.5) The tag filter is built from all tags (trimmed,
      deduped, sorted) and toggles filtering; chips show pressed state.
- [ ] ✅ MACHINE-E2E (2.5) Multi-select: per-row checkboxes, select-all,
      "N selected" toolbar; bulk delete asks behind a native `<dialog>` confirm
      and deletes server-side.
- [ ] ✅ MACHINE-E2E (2.5) "Add recipe" opens a native `<dialog>` (name only);
      an empty-after-trim name cancels and creates nothing; a valid name POSTs and
      navigates to the new recipe's **edit** screen (legacy add flow).
- [ ] ✅ MACHINE-E2E (2.5) UI state (selection, filters, search open, query)
      persists in sessionStorage across a reload.

## 3. Recipe view (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.5) Persons/time/tag chips render.
- [ ] ✅ MACHINE-E2E (2.5) Clicking an ingredient/step line toggles `enabled`
      optimistically and persists server-side (shared with every user); toggling
      back persists too.
- [ ] ✅ MACHINE-E2E (2.5) "Add enabled to shopping list" appends the enabled
      ingredients at the end, in order, with a toast (also when there are none).
- [ ] ✅ MACHINE-E2E (2.5) Notes and source render with URLs linkified
      (target `_blank`, `rel noopener`); newlines are preserved (pre-wrap).

## 4. Recipe edit (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.5) Name, persons, time, tags (space-separated), notes,
      source all edit and save (PUT with `If-Match: <rev>`); save navigates to the
      view.
- [ ] ✅ MACHINE-E2E (2.5) Ingredient/step lines: add and remove; a line whose
      id survives the edit keeps its `enabled` state (pure `mergeLines`, unit +
      e2e).
- [ ] ✅ MACHINE-E2E (2.5) A 400 validation error lists the field errors.
- [ ] ✅ MACHINE-E2E (2.5) **Stale-edit 412 scenario:** with the edit form open
      and dirty, change the same recipe elsewhere (second tab or curl) so the rev
      moves → Save → the "changed elsewhere" state appears; the user's edits are
      still in the form; "Refetch and re-apply my changes" PUTs against the fresh
      rev and navigates to the view; "Discard my changes and reload" reloads the
      fresh recipe. Nothing is ever silently overwritten.

## 5. Meal plans list (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.6) "Current" plans (today within start … start + days −
  1. render first under "Current meal plans", each showing today's meals;
     the rest render under "Other meal plans", sorted by name.
- [ ] ✅ MACHINE-E2E (2.6) Add via the name dialog → POST → navigates to the
      new plan's **edit** screen (legacy add flow); empty name cancels.
- [ ] ✅ MACHINE-E2E (2.6) Delete is behind a native `<dialog>` confirm and
      removes the plan server-side.
- [ ] ✅ MACHINE-E2E (2.6) **Null-start plan:** a plan with no start date
      renders in the list without dates and without current-plan logic — never a
      crash.

## 6. Meal plan view (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.6) Days render with their date (start + index,
      DST-safe UTC-midnight maths — unit-tested under both TZs); breakfast /
      lunch / dinner slots render; empty slots render nothing.
- [ ] ✅ MACHINE-E2E (2.6) Free-text meals are linkified.
- [ ] ✅ MACHINE-E2E (2.6) A recipe reference renders the recipe name + `(Np)`
  - its ingredient texts and links to `/recipe/:id`.
- [ ] ✅ MACHINE-E2E (2.6) **Dangling reference:** a meal whose `recipeId`
      points at a deleted recipe renders the muted non-link "(recipe deleted)"
      placeholder (plan-author call, flagged for owner review) — while the recipes
      collection is still loading it shows a muted "Loading…" instead, never a
      false "deleted".
- [ ] ✅ MACHINE-E2E (2.6) **Null-start plan:** the view lists its days as
      "Day N" without dates — never a crash.
- [ ] ✅ MACHINE-E2E (2.6) A failed recipes load (no cache) shows a loud
      `role=alert` error with a working Retry on the list, view, edit and
      select-recipe screens — never an eternal "Loading…".

## 7. Meal plan edit + select-recipe (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.6) Name + start date save (PATCH) with a "Saved" toast;
      an empty date input clears the start date; an invalid date is rejected with
      a visible error; an empty name is rejected with a visible error.
- [ ] ✅ MACHINE-E2E (2.6) Add day appends (also on a null-start plan — see the
      parity deviation note in `docs/architecture.md`); delete day is behind a
      confirm and the server renumbers the remaining days.
- [ ] ✅ MACHINE-E2E (2.6) Each meal's Select recipe / Change button navigates
      to `/meal-plans/select-recipe/:planId/:day/:meal`; there, a 3+ char search
      filters recipes, Select PUTs `{recipeId}` and returns to the plan's edit
      screen; free text PUTs `{text}` (trimmed; the button is disabled while
      empty); Clear PUTs `null` and is offered only when the meal has a value.
- [ ] ✅ MACHINE-E2E (2.6) An invalid select-recipe link (bad day number or
      meal) shows a `role=alert` error instead of crashing.

## 8. Shopping list (spec §5.3)

- [ ] ✅ MACHINE-E2E (2.7) Items render sorted by position; the empty state
      shows a hint.
- [ ] ✅ MACHINE-E2E (2.7) Add: the Add button is disabled while the input is
      empty/blank; a valid add POSTs the trimmed text, appends at the end, and
      opens inline editing on the new item **with focus**.
- [ ] ✅ MACHINE-E2E (2.7) Inline edit: Enter saves (PATCH, trimmed); Escape
      cancels; an empty-after-trim text keeps the editor open with a visible
      `role=alert` hint + `aria-invalid` and sends no PATCH; a kept-open editor
      still saves a real change; focus moving to an intra-row button does not
      save.
- [ ] 🔲 **MANUAL (carried real-browser check):** blur-save on inline edit.
      Headless Firefox runs unfocused, so only a synthetic `focusout` was
      machine-verified. In real desktop Firefox: start editing an item, change the
      text, then click elsewhere on the page (real blur) → the edit saves (PATCH)
      and the editor closes. Expected: the new text persists after a reload.
      Also verify: blurring with empty text keeps the editor open with the visible
      hint (fail-loudly), and clicking a move/delete button inside the same row
      does not save.
- [ ] ✅ MACHINE-E2E (2.7) Move up/down buttons (the accessible fallback) PUT
      the full id list; the server reorders; the UI converges via the SSE refetch;
      the buttons are disabled at the list boundaries.
- [ ] ✅ MACHINE-E2E (2.7, synthetic only) Drag reorder via the per-row handle
      with dispatched PointerEvents: the preview follows, the drop PUTs the full
      id list, the UI converges via SSE; auto-scroll near the viewport edge works
      (scrollY measured); a failed order PUT rolls back with a toast.
- [ ] 🔲 **MANUAL (carried real-device check):** real touch/WebView drag-and-
      drop on the shopping list. Only synthetic PointerEvents have been machine-
      verified. On the Nord 2T (WebView, the phase-6 APK or a debug build over
      `adb reverse`): drag an item by its ↕ handle with a finger → the row
      follows the finger, the list auto-scrolls near the edges, dropping reorders
      and persists after a reload. Expected: no conflict with page scrolling (the
      handle owns the gesture, `touch-action: none`), and the move up/down buttons
      remain a working fallback.
- [ ] ✅ MACHINE-E2E (2.7) Delete removes the item (optimistic) and the server
      renormalises positions to 1..n. (No confirm dialog — legacy parity; spec
      §5.3 lists no confirm for shopping delete.)
- [ ] ✅ MACHINE-UNIT + MACHINE-E2E (2.7) Order is always normalised 1..n with
      no gaps and no item lost, including reorders that omit items (server merge
      semantics, spec §7.3).

## 9. Two-tab live-sync scenarios (spec §8.3, Review Focus 4)

- [ ] ✅ MACHINE-E2E (2.4) Two tabs, same session: a mutation in tab A delivers
      an SSE event to tab B, which refetches the affected collection (debounced).
- [ ] ✅ MACHINE-E2E (2.7) **Concurrent reorder:** add an item in tab A while
      reordering in tab B → nothing is lost, positions stay 1..n; the visible tab
      converges on the server order via SSE; a hidden tab keeps last-known data
      (its stream is closed by design) and heals on re-activation.
- [ ] ✅ MACHINE-E2E (2.4) Becoming visible / back online revalidates loaded
      collections and reopens the SSE stream; an API-offline reload still renders
      the shell from the IndexedDB cache with the visible last-known-data notice,
      and heals back online.
- [ ] 🔲 MANUAL (two real devices): with the app open on two phones (or a
      phone + a desktop browser), add/reorder/delete a shopping item on one →
      the other updates within a couple of seconds without a reload. (Machine e2e
      covers two tabs in one browser; two real devices is the owner's check.)
- [ ] 🔲 MANUAL (two tabs, Task 3.5 cross-tab clear): with the app open in
      tab A and tab B, both logged in, log out in tab A → tab B drops to the
      login screen immediately on the broadcast (well within one SSE retry
      interval — no reload needed) and its IndexedDB cache is empty
      (devtools → Application → IndexedDB: the `rm5k` database is gone).
      ✅ MACHINE-UNIT: the cross-tab tests — a local clear broadcasts exactly
      once, a simulated remote clear clears the registry + cache without
      re-broadcasting (no ping-pong) (`client/src/data/cross-tab.test.ts`,
      `client/src/data/index.test.ts`).

## 10. Scroll restoration (Task 2.8; legacy spec of record)

- [ ] ✅ MACHINE-E2E (2.8) Scroll a long list, follow a link to a new screen →
      the new screen starts at top.
- [ ] ✅ MACHINE-E2E (2.8) Browser back → the list's scroll position restores
      once its content has rendered.
- [ ] ✅ MACHINE-E2E (2.8) In-app links (nav links, "← Recipes") restore the
      saved per-pathname position too (legacy `getKey = pathname` behavior).
- [ ] ✅ MACHINE-E2E (2.8) A user scroll around the restore is never overridden
      (wheel takeover); a body resize after the restore does not re-scroll.
- [ ] 🔲 MANUAL: repeat the above on a touch device — scroll with a finger,
      navigate, back → the position restores; start scrolling during the restore →
      the restore stops and never fights the finger.
- [ ] 🔲 MANUAL (owner confirms the behavior in the phase summary): note that
      positions are kept in memory per pathname — a full page reload starts at
      top (the legacy app persisted positions in sessionStorage across reloads
      via react-router; this port deliberately does not — see
      `docs/architecture.md`).

## 11. Accessibility pass (spec §8.6, Task 2.8 step 2)

- [ ] ✅ MACHINE-E2E (2.5, 2.6, 2.7, 2.8) Touch targets ≥ 44 px machine-
      measured on: shell nav links (52 px), shell action buttons (44), tag chips
      (44), recipe name links (44), toolbar links (44), selection checkbox labels
      (44×44), line toggles (44), dialog buttons (44), shopping add input/button,
      drag handle (44×44), row text button, inline edit input, move buttons,
      delete buttons, and the NotFound link (44) — at desktop and 360 px viewports.
- [ ] ✅ MACHINE-E2E (2.3, 2.5, 2.6, 2.7, 2.8) Every input has a real label or
      an `aria-label` (dynamic line rows); every icon-only button (↕, ↑, ↓) has an
      `aria-label`; every confirm is a native `<dialog>`; a global `:focus-visible`
      outline (2 px solid) exists.
- [ ] 🔲 MANUAL: keyboard-only pass — Tab through every screen: focus is
      always visible, every control is reachable and operable (Enter/Space),
      dialogs trap focus natively and Esc cancels.
- [ ] 🔲 MANUAL: screen-reader spot check (VoiceOver/TalkBack on the phone, or
      NVDA/Firefox on desktop): labels, `aria-pressed` states, `role=alert`
      errors and the toast are announced.
- [ ] 🔲 MANUAL: prose links inside notes/source/free text are intentionally
      inline below 44 px (inline-in-text exception, flagged for owner review) —
      confirm this is acceptable on the phone.

## 12. Mobile-emulation pass (Firefox responsive design mode)

- [ ] ✅ MACHINE-E2E (2.8, machine part) At a 360×640 viewport: the shell and
      the recipes list render, no horizontal overflow, nav links stay ≥ 44 px,
      scroll restoration works.
- [ ] 🔲 MANUAL: run the whole checklist above in Firefox responsive design
      mode (e.g. 360×640, touch enabled): every screen usable, no horizontal
      scrolling, no overlapping controls, dialogs fit the viewport, the shopping
      drag handle is reachable with a thumb.

## 13. Real-device checks (Nord 2T WebView — phase 6, carried here)

- [ ] 🔲 MANUAL: the two carried checks in sections 8 (real touch drag-and-
      drop, real-browser blur-save) executed on the device.
- [ ] 🔲 MANUAL: cold launch from the launcher with SW + data cached — real
      content visible ≤ 500 ms from splash end, no white flash (spec §13
      performance check; the SW itself is phase 3).
- [ ] 🔲 MANUAL: rotation and app-switching do not reload the page; back steps
      through screens; external links (linkified URLs, recipe sources) open in the
      default browser, not in the WebView.
- [ ] 🔲 MANUAL: airplane mode shows last-known data with the visible
      indicator (API-layer offline is machine-verified in 2.4; the
      document-level offline reload is section 15a below).

## 14. Deferred Fairphone /e/OS run

- [ ] 🔲 MANUAL: the whole checklist on the Fairphone (/e/OS) — deferred by
      owner decision 2027-01-01 (risk accepted); mandatory before cutover
      (phase 6).

## 15. PWA: offline read mode, update banner, 426 (phase 3, Task 3.3)

**Every scenario in this section requires a PRODUCTION build** (`npm run
build:client`, the tab-1 server serving `client/dist`). In dev mode
(`npm run dev:client`) there is **no service worker at all** — watch mode
emits no `sw.js` and the app does not register one (an explicit production-
only feature gate in the code; dev builds register no SW) — so no SW
scenario (offline launch, update banner, 426) can be run against a dev
build. This amends the earlier "a controlling SW may serve one stale shell"
caveat: that situation cannot arise anymore, because dev mode never
registers a SW.

- [ ] 🔲 MANUAL (a) **Offline launch:** with the app loaded and SW-controlled
      (Setup steps 2–4), stop the tab-1 server (or go airplane mode) and
      reload → the last-known data renders (SW precache shell + IndexedDB
      cache), the header shows the visible **Offline** indicator, and every
      mutating control is disabled: shell theme toggle + logout; recipes list
      Add recipe + bulk Delete; recipe view ingredient/step line toggles +
      Add enabled to shopping list; recipe edit Save & close + the 412
      "Refetch and re-apply" (the GET-only "Discard and reload" and the local
      line editors stay enabled); meal-plan list Add meal plan + Delete;
      meal-plan edit Save + Add a day + Delete day (the meal Select/Change
      buttons only navigate and stay enabled); select-recipe Select + Set
      free text + Clear; shopping list Add input + button, inline edit, Delete,
      move up/down buttons and the drag handle. ✅ MACHINE-UNIT: the offline
      write refusal (typed `OfflineError` before fetch) and the rollback test.
- [ ] 🔲 MANUAL (b) **Offline write attempt:** while offline, attempt any
      mutation — including one whose control cannot be disabled, e.g. a drag
      already in progress when the network drops → a toast ("… You are
      offline — this change was not saved.") and NOTHING changes: nothing is
      queued, no half-applied edit, the optimistic change rolls back
      completely. ✅ MACHINE-UNIT: `OfflineError` thrown before fetch (the
      network is never reached) + the `optimisticMutation` rollback test.
- [ ] 🔲 MANUAL (c) **Update banner:** re-run `npm run build:client` with any
      client change, then reload the page (the update check fetches the new
      `sw.js`) → the non-blocking "New version available" banner appears below
      the header; a mid-edit session is NEVER interrupted (install never
      skipWaits; a natural controllerchange does not reload); the banner's
      Reload applies the update. ✅ MACHINE-UNIT: the updatefound → installed
      → updateAvailable transition and the reload-only-when-requested
      controllerchange tests.
- [ ] 🔲 MANUAL (d) **426 simulation:** in tab 3, bump `API_MAJOR` to 2 in
      `server/src/server.ts` locally, restart the tab-1 server, reload the OLD
      client → exactly ONE automatic reload, then the blocking "Update
      required" state holds with its manual Reload button — no reload loop.
      Revert the bump afterwards. ✅ MACHINE-UNIT: the `shouldAutoReload` loop
      guard and the once-per-session controllerchange reload tests.
- [ ] 🔲 MANUAL (e) **Dev-mode caveat (note):** in dev mode there is NO
      service worker at all — dev builds do not register the SW (watch mode
      emits no `sw.js`; registration is gated to production builds in the
      code) — so no offline launch, no update banner, no 426 auto-reload;
      all SW scenarios require a PRODUCTION build.

## 16. PWA: installability, manifest + icons (phase 3, Task 3.4)

**Every scenario in this section requires a PRODUCTION build** (`npm run
build:client`, the tab-1 server serving `client/dist`) — the manifest and the
icons are emitted by the production build, and installability requires the
service worker (section 15's production-only note applies here too).

- [ ] 🔲 MANUAL (a) **Installability in Chrome:** open the production build in
      Chrome (desktop, or Android Chrome on the Nord 2T) → the install prompt
      appears (the omnibox install icon, or menu → "Install app"); install →
      the installed app launches **standalone** (no browser chrome) straight to
      content, named "Recipe Manager 5000" / "RM5K", with the RM5K icon on the
      launcher or home screen. ✅ MACHINE-UNIT: the build emits
      `manifest.webmanifest` + the four icons at the dist root, index.html
      links the manifest, the manifest parses as JSON with the spec §8.5
      fields and its icon paths name exactly the copied files, and the SW
      precache list includes them (`client/build.test.ts`).
- [ ] 🔲 MANUAL (b) **Maskable icon safe zone:** on launchers that mask icons
      to a circle (Android adaptive icons), the installed icon is never cropped
      into the logo — the peppers sit inside the safe circle on the seamless
      `#f3eed9` background. ✅ MACHINE-UNIT: the generator tests assert every
      non-background pixel lies inside the safe circle (center ± 40% of size),
      every corner pixel is exactly rgb(243,238,217), and the content is
      non-empty (`client/scripts/maskable-icons.test.ts`).
- [ ] 🔲 MANUAL (c) **Spec §13 performance check (owner-run, Nord 2T):** cold
      launch from the launcher with SW + data cached → real content visible
      ≤ 500 ms from splash end, no white flash. This is the same item carried
      in section 13; it is recorded here as the phase-3 owner-run performance
      check now that the SW, the manifest and the icons all exist.
