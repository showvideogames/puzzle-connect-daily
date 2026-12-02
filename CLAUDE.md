# Rainbow Categories and Mini — agent instructions

Read this first in every AI session. `AGENTS.md` points here; this file is the single source.
When this file and the code disagree, the code wins: fix this file in the same pull request.

## What the game is

Rainbow Categories is a daily word puzzle: group 16 words into four categories with a
four-mistake limit, and find the hidden Rainbow category. Mini lives in the same repository:
three groups of three words (Green, Blue, Red) with three mistakes. Player rules are in
`src/pages/HowToPlay.tsx`. Mini has its own behaviour; treat it separately when changing it.

## Studio rules (not negotiable)

- The founder is the game designer and puzzle author. Do not write, alter, select, schedule or
  publish puzzles, clues, answers, word lists or scoring rules.
- Never reveal unreleased answers in a pull request, issue, commit message or log.
- Draft pull requests only. No merge and no deploy without the founder's approval.
- No hosted or player data: never call the live site, API or database. Use fictional fixtures.
- Never weaken a valid test (no deleting, skipping or loosening an assertion) to get green.

## Commands

Node 22 or newer (`engines` in `package.json`). Results below were recorded on `main` at
`6abf4de` on 2026-11-29, with Node 22.23.5 and npm 10.9.9, in a clean checkout, no `.env` file.

| Step | Command | Result on `main` |
| --- | --- | --- |
| Install | `npm ci` | passes (about 16 s) |
| Typecheck | `npm run typecheck` (runs `typecheck:app`, `typecheck:social`, `typecheck:e2e`) | passes, all three |
| Unit tests | `npm test` (Vitest, jsdom, `src/**/*.test.*`) | **fails**: 5 failed, 2301 passed (about 5 min) |
| Lint | `npm run lint` | **fails**: 60 errors, 30 warnings |
| Build | `npm run build` (output in `dist/`) | passes |
| Schema and fixtures | `npm run e2e:db:verify` (in-process Postgres, no Docker) | passes |

Historical failures at `6abf4de`:

- `npm test`: `src/test/communityPuzzles.test.tsx` (2 tests, menu link labels),
  `src/test/createLeaveGuard.test.tsx` (2 tests, menu links not found),
  `src/test/customCommunity.test.tsx` (1 test, menu link not found).
- `npm run lint`: 42 `no-explicit-any`, 14 `no-empty`, 2 `no-empty-object-type`,
  1 `no-control-regex`, 1 `no-require-imports`, spread over 21 files.

The ordered local integration of #142 and #140 on main `ffc86084` passed all 2,315 unit tests.
#142 corrected the five menu expectations above. Require a successful unit-test exit, including
zero unhandled errors. For lint, compare against the current base and check for new findings.

CI (`.github/workflows/e2e.yml`) runs on every pull request: typecheck, then
`e2e:db:verify` and `db:rehearse-reset`, then the browser suite. CI does not run `npm test`
or `npm run lint`, so run those yourself. `vite build` does not check types.

Not run for this file, so no result is claimed:

- Browser suite: `e2e:up`, `e2e:reset`, `e2e:test`, `e2e:smoke`, `e2e:community` and the other
  Playwright commands. They need Docker and a disposable local Supabase stack. Read
  `e2e/README.md` (especially its Safety section) before using them.
- `npm run dev`: needs a local environment made from `.env.example`. Ordinary Vite dev is not
  a backend isolation guarantee (see `README.md`).
- The other `e2e:db:*` scripts, `db:rehearse-reset` and `db:change-preview` are described in
  their own headers as in-process or git-only; check the header in `e2e/scripts/` first.
- `covers:emoji`, `db:teardown-sql` and `db:manifest` (without `--check`) rewrite committed
  files, including a migration and the ownership manifest. Leave them alone unless the issue
  asks for exactly that.

## Never run these

They touch hosted state or need the founder's credentials. This is from each script's own header.

- `npm run phase2:hosted` — talks to the hosted project with a personal access token.
- `npm run phase2:restore` — builds a restore script for hosted data; has a hosted target.
- `npm run workos:hosted-beta` — changes sign-in wiring on the hosted project.
- `npm run workos:local` — needs a WorkOS staging API key.
- `npm run preview:check` — drives a hosted preview and reads and cleans up the hosted database.
- `npm run trim:assets` — downloads and re-uploads images in hosted storage.
- `node scripts/verify-api-key-rotation.mjs` — probes the hosted project's API keys.
- Any Supabase CLI command against the root `supabase/` directory: its `config.toml` names the
  hosted project. Never apply a migration to a hosted database.

## Where things live

- `src/pages/` — one file per screen. Routes are in `src/App.tsx` (`/`, `/mini`, `/archive`,
  `/create`, `/community`, `/friends`, `/admin` and more).
- `src/components/` — the board, tiles, headers, modals, results; subfolders for `account`,
  `admin`, `archive`, `builder`, `community`, `results`, `social`; `ui/` is shadcn primitives.
- `src/hooks/` — game state (`useGame.ts`, `useGameSession.ts`), sign-in, drafts.
- `src/lib/` — rules and helpers: `miniRules.ts`, `puzzleFormat.ts`, `hints.ts`, `shareText.ts`,
  `gameStats.ts`, `noHintStreak.ts`, `customPuzzles.ts` and others.
- `src/integrations/supabase/` — the database client. `src/social/` — the friends and groups layer.
- `src/test/` — the unit suite. `src/dev/` and `src/showcase/` — fixture pages with fictional data.
- `supabase/migrations/` — the whole database schema (`0001` to `0014`).
  `supabase/functions/` — edge functions (`submit-feedback`, `social-gateway`).
  `supabase/RAINBOW-OWNED-OBJECTS.md` — exactly which database objects Rainbow owns.
- `e2e/` — the browser suite, its fixtures and scripts, and `e2e/README.md`.
- `shared-service/` — an unapplied change proposal for the shared hub; see its README.
- `docs/` — `CONFIG-INVENTORY.md` (every environment value), `RESULTS-COPY.md` (every
  end-of-game message), Community Puzzles preview and release notes.
- `evidence/`, `demo/`, `design-reference/` — review screenshots and demos, not app code.

Read `docs/CONFIG-INVENTORY.md`, `supabase/RAINBOW-OWNED-OBJECTS.md` and `e2e/README.md` before
any account or persistence work. Sign-in is shared with other studio games; that does not make
another game's tables Rainbow's.

## Definition of done

1. The change does what the issue asked and nothing outside its stated scope.
2. `npm run typecheck` and `npm run build` pass; `npm run e2e:db:verify` passes.
3. `npm test` exits successfully. `npm run lint` has no new findings compared with the current base.
4. No puzzle content changed and no unreleased answer appears anywhere in the work.
5. One draft pull request, written for a non-engineer: what changed, the commands you ran
   with their summary lines before and after, how to check it, risks, and how to roll back.
6. Nothing merged, deployed or applied to a database. The founder decides that.
