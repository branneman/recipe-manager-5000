# AGENTS.md

Recipe Manager 5000 (RM5K): a small household app — recipes, meal plans, a shared
shopping list — for two people on two phones and any browser. This file holds the
rules for working in this repo.

**The rewrite is specified, not yet built.** Before any rewrite work, read
`docs/specs/2026-12-31-rm5k-rewrite.md` — it is authoritative for architecture,
phases and the feature parity target. Until cutover, the code under `src/` is the
functional spec of record and the production app.

## Current state and target

- **Today:** React 18 + MUI + Firebase (Auth + Realtime Database), built with Vite,
  deployed to GitHub Pages under `/recipe-manager-5000/`.
- **Target (per the spec):** TypeScript run directly by Node 24 (`>=24.22.1`, erasable
  syntax only, relative imports carry `.ts`), npm workspaces `shared/` `server/`
  `client/`, React bundled by esbuild, `node:sqlite` storage, zero third-party runtime
  dependencies on the server, a Kotlin WebView shell with no AndroidX, deployed as a
  cosign-signed container image under the host's app contract.

## Reference repos (readable)

- `../money` — the architecture precedent this rewrite follows
  (`docs/architecture.md`, `docs/infra.md`, `docs/android.md`, its `CLAUDE.md`).
- the private infra repo (local sibling checkout) — the deployment contract every
  app on the host lives under. Private: never copy vault material or host
  internals out of it; production runs are the owner's.

## Data protection: hard rules

- **This repo is public.** No credential, key, token or vault material is ever
  committed — the Firebase API key in `src/util/firebase.js` is retired at cutover.
- **Real user data never enters this repo or this directory.** No Firebase export, no
  production database, no production config. If a file looks like real export data,
  stop and tell the user; do not open it.
- The hostname is public DNS and **may** be committed (owner, 2026-12-31); credentials
  stay out absolutely. Code stays host-agnostic regardless: origin from env, requests
  validated against the received `Host` header.
- **Never touch production.** No SSH to the host, no `docker exec` against production,
  no reading production logs, backups or the host's secret store. Production runs are
  done by the user.

## The one-way arrow

This repo knows nothing about the host's infrastructure: no compose file, no
reverse-proxy config, no network name, no volume name, no host path. The host
declaration for this app lives in the private infra repo and is the owner's workstream. What this repo provides instead:
the `Dockerfile`, `.dockerignore`, the CI workflow, `.env.example` (variable names
only) and `docs/infra.md`.

## Dependencies

- Server workspaces: **zero third-party runtime dependencies** (a test enforces this
  once the rewrite lands).
- Client: an allowlist only — `react`, `react-dom` (test-enforced).
- Android: Kotlin's standard library and nothing else; every Gradle artifact pinned in
  `android/gradle/verification-metadata.xml`.
- Ask before adding any dependency, runtime or development, anywhere; say what it
  replaces and why the platform cannot do it.

## Commands

- **Today (pre-rewrite):** `npm start` (Vite + Vitest), `npm run build`,
  `npm test` (Vitest), `npm run deploy` (version bump + gh-pages).
- **After the rewrite's phase 0** (see the spec): `npm test` (`node --test` with
  `TZ=Europe/Amsterdam` pinned), `npm run typecheck` (`tsc --noEmit`),
  `npm run lint`, `npm run format:check`. The pre-commit hook runs all of them;
  never bypass it with `--no-verify`.

## Code conventions

- **Functional style.** Pure functions, data in → data out, I/O at the edges with the
  clock injected; small modules, explicit names, no cleverness.
- **No silent error handling.** No empty `catch`, no defaults that paper over missing
  data. Fail loudly and exit non-zero — on the host, exit codes are the alerting
  interface.
- TypeScript run directly by Node: erasable syntax only (no `enum`, `namespace`,
  parameter properties), `import type` for type-only imports.
- Keep the existing Prettier config (no semicolons, single quotes, 2 spaces,
  import-sort plugin).
- Tests sit next to the code they test, as `*.test.ts`; pure functions are tested
  first.

## Working conventions

- Anything beyond a small change is done in a **git worktree**; run `npm ci` in it
  first thing. The main checkout stays on `main`.
- **Rebase + fast-forward only; never a merge commit.** Before integrating: rebase onto
  `main`, ff-merge locally, run the full suite on the merged `main`, and only then
  push. Never push a branch straight onto the remote `main`.
- **After a push, watch the run:** `gh run watch <id> --exit-status`; on failure read
  the failed log. A red run left unwatched is worse than a red run.
- **Conventional commits:** `type(scope): message` (types: `feat`, `fix`, `docs`,
  `test`, `refactor`, `perf`, `chore`, `ci`, `security`).
- **Docs:** durable docs live flat in `docs/`, named for what they are, never dated;
  feature specs live in `docs/specs/YYYY-MM-DD-<slug>.md`; a spec's plan sits in
  `docs/plans/` under the same name. Never use `superpowers` in a folder name.
- A decision made while building goes into the durable doc, not only the spec.
