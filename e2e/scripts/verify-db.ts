/**
 * The Docker-free half of the harness: prove the SCHEMA and the FIXTURES on
 * a real Postgres engine, in-process.
 *
 * `npm run e2e:db:verify`
 *
 * WHAT THIS IS
 * ------------
 * PGlite is genuine PostgreSQL compiled to WebAssembly. This script starts an
 * empty one, applies the pre-git baseline and every migration in order, then
 * runs the ENTIRE seed through the application's own RPCs — which means
 * `validate_puzzle_content`, `validate_custom_puzzle_content`,
 * `admin_save_puzzle`'s versioning logic and the admin-role check all really
 * execute, in PL/pgSQL, against real tables.
 *
 * WHAT THIS IS NOT
 * ----------------
 * It is not the E2E environment and it does not replace it. There is no
 * PostgREST and no GoTrue here, so nothing about HTTP request shapes,
 * table-level GRANTs, JWT handling or the browser is exercised. A green run
 * here means "the schema builds and the fixtures are valid"; it says nothing
 * about whether the app works. Only `npm run e2e:test` answers that.
 *
 * It exists because (a) it is the fastest possible check that a new migration
 * has not broken the clean-database path, and (b) on a machine with no
 * container runtime it is the most that CAN be verified — stated plainly
 * rather than dressed up as coverage it does not have.
 */

import { PGlite } from "@electric-sql/pglite";
import { applySchemaPlan, buildSchemaPlan } from "./lib/schema.ts";
import { seedFixtures, type SeedBackend } from "./lib/seed-core.ts";
import {
  ACCOUNTS,
  CUSTOM_PUBLIC,
  FULL_CLASSIC,
  FULL_RAINBOW,
  MINI_RAINBOW,
  OFFICIAL_PUZZLES,
} from "../fixtures/catalog.ts";

/** Identity switching, the same contract auth.uid() implements on a real instance. */
async function actAs(db: PGlite, userId: string | null): Promise<void> {
  const claims = userId ? JSON.stringify({ sub: userId, role: "authenticated" }) : "";
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims]);
}

function pgliteSeedBackend(db: PGlite): SeedBackend {
  return {
    async createAccount(email, _password, globalUserId) {
      // A Rainbow account is an auth user + a custom:platform identity +
      // the accounts row ensure_account() derives from it. The stubbed auth
      // schema holds the first two; the real RPC creates the third, exactly
      // as the client does after a sign-in.
      const user = await db.query<{ id: string }>(
        "insert into auth.users (email) values ($1) returning id",
        [email]
      );
      const userId = user.rows[0].id;
      await db.query(
        "insert into auth.identities (user_id, provider, provider_id, identity_data) values ($1, 'custom:platform', $2, $3::jsonb)",
        [userId, globalUserId, JSON.stringify({ sub: globalUserId, email })]
      );
      await actAs(db, userId);
      const account = await db.query<{ global_user_id: string }>("select * from public.ensure_account()");
      await actAs(db, null);
      if (account.rows[0]?.global_user_id !== globalUserId) {
        throw new Error(`ensure_account() did not link ${email} to ${globalUserId}`);
      }
      return userId;
    },
    async grantAdmin(userId) {
      await db.query("insert into public.user_roles (user_id, role) values ($1, 'admin')", [userId]);
    },
    async saveOfficialPuzzle(adminUserId, metadata, content) {
      await actAs(db, adminUserId);
      const result = await db.query<{ result: { puzzle_id: string } }>(
        "select public.admin_save_puzzle(null, $1::jsonb, $2::jsonb) as result",
        [JSON.stringify(metadata), JSON.stringify(content)]
      );
      return result.rows[0].result.puzzle_id;
    },
    async createCustomPuzzle(creatorName, title, visibility, content) {
      // A visitor to /create is anonymous; seed it as one.
      await actAs(db, null);
      const result = await db.query<{
        result: { puzzle_id: string; share_id: string; short_code: string | null };
      }>("select public.create_custom_puzzle($1, $2, $3, $4::jsonb) as result", [
        creatorName,
        title,
        visibility,
        JSON.stringify(content),
      ]);
      const row = result.rows[0].result;
      return { puzzleId: row.puzzle_id, shareId: row.share_id, shortCode: row.short_code ?? null };
    },
  };
}

interface Check {
  name: string;
  run: (db: PGlite) => Promise<void>;
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

/**
 * Assertions about what the seed actually produced. These are the invariants
 * the browser tests will lean on, checked here first so a broken fixture
 * fails in two seconds rather than in a browser five minutes later.
 */
const CHECKS: Check[] = [
  {
    // The same fixtures src/test/skillScore.test.ts pins for the browser
    // copy of the formula. If either side changes without the other, one
    // of the two fails.
    name: "the SQL skill score matches the browser formula on shared fixtures",
    async run(db) {
      const cases: [boolean, number, string[], boolean, string | null, string, number][] = [
        // Full — the examples in the brief, then each rule on its own.
        [true, 0, ["orange", "green", "blue", "red"], true, "in_game", "full", 96],
        [true, 0, ["red", "orange", "green", "blue"], true, "post_game", "full", 99],
        [true, 0, ["red", "blue", "green", "orange"], false, null, "full", 99],
        [true, 0, ["red", "blue", "green", "orange"], true, "post_game", "full", 100],
        [true, 1, ["orange", "blue", "green", "red"], true, "in_game", "full", 89],
        [false, 4, ["red", "blue"], true, "post_game", "full", 69],
        [true, 0, ["orange", "green", "blue", "red"], false, null, "full", 95],
        [true, 1, ["orange", "green", "blue", "red"], false, null, "full", 88],
        [true, 2, ["orange", "green", "blue", "red"], false, null, "full", 81],
        [true, 3, ["orange", "green", "blue", "red"], false, null, "full", 74],
        [true, 0, ["green", "orange", "blue", "red"], false, null, "full", 96],
        [true, 0, ["blue", "orange", "green", "red"], false, null, "full", 97],
        [true, 0, ["red", "orange", "green", "blue"], false, null, "full", 98],
        [true, 2, ["red", "blue", "green", "orange"], false, null, "full", 85],
        [true, 2, ["red", "blue", "orange", "green"], false, null, "full", 84],
        [false, 4, [], false, null, "full", 50],
        [false, 4, ["orange"], false, null, "full", 54],
        [false, 4, ["blue", "red"], false, null, "full", 68],
        [false, 4, [], true, "post_game", "full", 51],
        [true, 3, ["orange", "green", "blue", "red"], true, null, "full", 75],
        // Mini — the original formula, unchanged.
        [true, 0, ["red", "blue", "green"], false, null, "mini", 95],
        [true, 0, ["green", "blue", "red"], false, null, "mini", 90],
        [true, 0, ["green", "blue", "red"], true, "in_game", "mini", 94],
        [true, 0, ["green", "blue", "red"], true, "post_game", "mini", 91],
        [false, 4, ["green", "blue"], false, null, "mini", 58],
        [false, 4, ["red"], false, null, "mini", 56],
      ];
      for (const [won, mistakes, order, rainbow, source, format, expected] of cases) {
        const r = await db.query<{ score: number }>(
          "select public.skill_score($1, $2, $3::jsonb, $4, $5, $6) as score",
          [won, mistakes, JSON.stringify(order), rainbow, source, format]
        );
        expect(
          r.rows[0].score === expected,
          `skill_score(${won}, ${mistakes}, ${JSON.stringify(order)}, ${rainbow}, ${source}, ${format}) = ${r.rows[0].score}, expected ${expected}`
        );
      }
    },
  },
  {
    name: "the puzzle report aggregates real sessions and their wrong guesses",
    async run(db) {
      await actAs(db, null);
      const puzzle = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = 'full'",
        [FULL_RAINBOW.date]
      );
      const puzzleId = puzzle.rows[0].id;
      const g = FULL_RAINBOW.groups;
      // Three from the easiest category plus one from the next: a classic
      // "one away" miss, submitted by both players so it tops the report.
      const wrongGuess = [g[0].words[0], g[0].words[1], g[0].words[2], g[1].words[0]];

      async function play(opts: { mistakes: number; order: string[]; rainbow: boolean; rainbowIndex: number | null }) {
        const identity = await db.query<{ device_id: string; device_token: string }>(
          "select * from public.create_device_identity()"
        );
        const { device_id, device_token } = identity.rows[0];
        const session = await db.query<{ id: string }>(
          "select public.create_game_session($1, $2, $3, 'daily') as id",
          [puzzleId, device_id, device_token]
        );
        const sessionId = session.rows[0].id;
        expect(!!sessionId, "create_game_session should return a session id for a published puzzle");
        const events = [
          {
            guess_number: 1,
            words: wrongGuess,
            correct: false,
            group_name: null,
            guessed_at: new Date().toISOString(),
            is_rainbow_attempt: false,
            is_one_away: true,
            is_almost_rainbow: false,
            active_time_seconds: 10,
            groups_solved: 0,
          },
        ];
        const recorded = await db.query<{ n: number }>(
          "select public.record_guess_events($1, $2, $3, $4::jsonb) as n",
          [sessionId, device_id, device_token, JSON.stringify(events)]
        );
        expect(recorded.rows[0].n === 1, "record_guess_events should insert the wrong guess");
        const done = await db.query<{ ok: boolean }>(
          `select public.finalize_game_session($1, $2, $3, true, $4, 120, $5, $6, $7::jsonb, false, '', true, null) as ok`,
          [sessionId, device_id, device_token, opts.mistakes, opts.rainbow, opts.rainbowIndex, JSON.stringify(opts.order)]
        );
        expect(done.rows[0].ok === true, "finalize_game_session should accept the completed session");
      }

      // Player A: one mistake, easiest-first, Rainbow spotted mid-game → 88 + 0 + 1 = 89.
      await play({ mistakes: 1, order: ["orange", "green", "blue", "red"], rainbow: true, rainbowIndex: 2 });
      // Player B: one mistake, full reverse order, no Rainbow → 88 + 4 = 92.
      await play({ mistakes: 1, order: ["red", "blue", "green", "orange"], rainbow: false, rainbowIndex: null });

      const result = await db.query<{ report: Record<string, unknown> }>(
        "select public.get_puzzle_report($1) as report",
        [puzzleId]
      );
      const report = result.rows[0].report;
      expect(report.total_players === 2, `total_players = ${report.total_players}, expected 2`);
      expect(report.wins === 2, `wins = ${report.wins}, expected 2`);
      expect(report.perfect === 0, `perfect = ${report.perfect}, expected 0`);
      expect(report.players_with_wrong_guess === 2, `players_with_wrong_guess = ${report.players_with_wrong_guess}, expected 2`);
      expect(report.rainbow_in_game === 1, `rainbow_in_game = ${report.rainbow_in_game}, expected 1`);
      expect(report.rainbow_post_game === 0, `rainbow_post_game = ${report.rainbow_post_game}, expected 0`);
      const first = report.first_solved as Record<string, number>;
      expect(first.orange === 1 && first.red === 1, `first_solved = ${JSON.stringify(first)}`);
      const scores = report.score_counts as Record<string, number>;
      expect(scores["89"] === 1 && scores["92"] === 1, `score_counts = ${JSON.stringify(scores)}, expected {89:1, 92:1}`);
      const common = report.common_wrong_guesses as { words: string[]; players: number; one_away: boolean }[];
      expect(common.length === 1, `expected one distinct wrong guess, got ${common.length}`);
      expect(common[0].players === 2, `the shared wrong guess should count 2 players, got ${common[0].players}`);
      expect(common[0].one_away === true, "the shared wrong guess should be flagged one away");
      const expectedWords = [...wrongGuess].map((w) => w.toUpperCase()).sort();
      expect(
        JSON.stringify(common[0].words) === JSON.stringify(expectedWords),
        `wrong-guess words ${JSON.stringify(common[0].words)}, expected ${JSON.stringify(expectedWords)}`
      );
    },
  },
  {
    // Runs after the report check above, on the same puzzle (whose two
    // players each made one wrong guess; one found the Rainbow in play after
    // two categories).
    name: "the crowd report never counts finding the Rainbow as a wrong guess",
    async run(db) {
      await actAs(db, null);
      const pr = await db.query<{ id: string }>("select id from public.puzzles where date = $1 and format = 'full'", [
        FULL_RAINBOW.date,
      ]);
      const puzzleId = pr.rows[0].id;
      const byDifficulty = (d: number) => FULL_RAINBOW.groups.find((g) => g.difficulty === d)!.words;
      const [Y, G, B, R] = [byDifficulty(1), byDifficulty(2), byDifficulty(3), byDifficulty(4)];
      const herring = FULL_RAINBOW.rainbowHerring!;
      const miss = [Y[0], Y[1], G[0], G[1]];
      const colour: Record<number, string> = { 1: "orange", 2: "green", 3: "blue", 4: "red" };

      async function finish(guesses: string[][], opts: { mistakes: number; rainbowIndex: number | null }) {
        const id = (await db.query<{ device_id: string; device_token: string }>("select * from public.create_device_identity()")).rows[0];
        const sessionId = (
          await db.query<{ id: string }>("select public.create_game_session($1, $2, $3, 'daily_home') as id", [
            puzzleId, id.device_id, id.device_token,
          ])
        ).rows[0].id;
        const events = guesses.map((words, i) => {
          const group = FULL_RAINBOW.groups.find((g) => g.words.every((w) => words.includes(w)));
          return { guess_number: i + 1, words, correct: !!group, group_name: group ? colour[group.difficulty] : null };
        });
        await db.query("select public.record_guess_events($1, $2, $3, $4::jsonb)", [
          sessionId, id.device_id, id.device_token, JSON.stringify(events),
        ]);
        await db.query(
          `select public.finalize_game_session($1, $2, $3, true, $4, 60, $5, $6, '["orange","green","blue","red"]'::jsonb, false, '', true, null)`,
          [sessionId, id.device_id, id.device_token, opts.mistakes, opts.rainbowIndex !== null, opts.rainbowIndex]
        );
        return { ...id, sessionId, guesses: guesses.length };
      }

      // Perfect, and found the Rainbow first (before any category).
      await finish([herring, Y, G, B, R], { mistakes: 0, rainbowIndex: 0 });
      // Perfect, never found it.
      await finish([Y, G, B, R], { mistakes: 0, rainbowIndex: null });
      // One real mistake, then found it last through the post-game prompt.
      const p3 = await finish([miss, Y, G, B, R], { mistakes: 1, rainbowIndex: null });
      await db.query(
        "select public.record_bonus_rainbow($1, $2, $3, $4, $5::jsonb, true, now(), 60, 4::smallint)",
        [p3.sessionId, p3.device_id, p3.device_token, p3.guesses + 1, JSON.stringify(herring)]
      );

      const report = (await db.query<{ r: Record<string, unknown> }>("select public.get_puzzle_report($1) as r", [puzzleId]))
        .rows[0].r;
      const total = report.total_players as number;
      expect(total === 5, `total_players = ${total}, expected 5`);
      expect(report.perfect === 2, `perfect = ${report.perfect}, expected 2`);
      expect(
        report.players_with_wrong_guess === 3,
        `players_with_wrong_guess = ${report.players_with_wrong_guess}, expected 3 (the Rainbow finder with no mistakes is perfect, not wrong)`
      );
      expect(
        (report.perfect as number) + (report.players_with_wrong_guess as number) === total,
        "perfect and wrong-guess players must be the same finishers, adding up to the total"
      );
      const herringKey = JSON.stringify([...herring].map((w) => w.toUpperCase()).sort());
      const listed = report.common_wrong_guesses as { words: string[]; players: number }[];
      expect(!listed.some((g) => JSON.stringify(g.words) === herringKey), `the Rainbow's words must not be listed: ${JSON.stringify(listed)}`);
      const missKey = JSON.stringify([...miss].map((w) => w.toUpperCase()).sort());
      expect(listed.some((g) => JSON.stringify(g.words) === missKey), "a real wrong guess must still be listed");
      expect(listed.length === 2, `expected the two real wrong guesses, got ${JSON.stringify(listed)}`);
      expect(report.rainbow_found === 3, `rainbow_found = ${report.rainbow_found}, expected 3`);
      expect(report.rainbow_first === 1, `rainbow_first = ${report.rainbow_first}, expected 1`);
      expect(report.rainbow_last === 1, `rainbow_last = ${report.rainbow_last}, expected 1`);
    },
  },
  {
    // The database half of the Luck Score: who counts, and whose path
    // matches. The browser half (the formula, the 500-player threshold,
    // the wording) is pinned in src/test/luckScore.test.ts.
    name: "Luck counts only eligible first attempts and matches exact ordered paths",
    async run(db) {
      await actAs(db, null);
      const puzzleRow = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = 'full'",
        [FULL_CLASSIC.date]
      );
      const puzzleId = puzzleRow.rows[0].id;
      const words = (d: number) => FULL_CLASSIC.groups.find((g) => g.difficulty === d)!.words;
      const [Y, G, B, R] = [words(1), words(2), words(3), words(4)];
      const colour: Record<number, string> = { 1: "orange", 2: "green", 3: "blue", 4: "red" };
      const groupOf = (guess: string[]) => {
        const set = new Set(guess.map((w) => w.toUpperCase()));
        return FULL_CLASSIC.groups.find((g) => g.words.every((w) => set.has(w)));
      };
      // Four wrong guesses, each one word from every category.
      const W = [0, 1, 2, 3].map((i) => [Y[i], G[(i + 1) % 4], B[(i + 2) % 4], R[(i + 3) % 4]]);

      interface Identity { device_id: string; device_token: string }
      interface Played extends Identity { sessionId: string; official: boolean; guesses: number }

      async function newIdentity(): Promise<Identity> {
        const r = await db.query<Identity>("select * from public.create_device_identity()");
        return r.rows[0];
      }

      async function play(guesses: string[][], identity?: Identity): Promise<Played> {
        const id = identity ?? (await newIdentity());
        const s = await db.query<{ id: string }>(
          "select public.create_game_session($1, $2, $3, 'daily_home') as id",
          [puzzleId, id.device_id, id.device_token]
        );
        const sessionId = s.rows[0].id;
        expect(!!sessionId, "create_game_session should return a session id");
        const order: string[] = [];
        let mistakes = 0;
        const events = guesses.map((g, i) => {
          const group = groupOf(g);
          if (group) order.push(colour[group.difficulty]);
          else mistakes += 1;
          return {
            guess_number: i + 1,
            words: g,
            correct: !!group,
            group_name: group ? colour[group.difficulty] : null,
            guessed_at: new Date().toISOString(),
            is_rainbow_attempt: false,
            is_one_away: false,
            is_almost_rainbow: false,
            active_time_seconds: 10 * (i + 1),
            groups_solved: order.length,
          };
        });
        await db.query("select public.record_guess_events($1, $2, $3, $4::jsonb)", [
          sessionId, id.device_id, id.device_token, JSON.stringify(events),
        ]);
        const won = order.length === 4;
        const done = await db.query<{ ok: boolean }>(
          `select public.finalize_game_session($1, $2, $3, $4, $5, 60, false, null, $6::jsonb, false, '', true, null) as ok`,
          [sessionId, id.device_id, id.device_token, won, mistakes, JSON.stringify(order)]
        );
        return { ...id, sessionId, official: done.rows[0].ok === true, guesses: guesses.length };
      }

      // guessedAt defaults to a fresh, distinct time per submission, as the
      // browser captures it at each Submit.
      let clock = Date.parse("2026-06-12T12:00:00Z");
      async function bonus(p: Played, guessNumber: number, bonusWords: string[], correct: boolean, guessedAt?: string) {
        const at = guessedAt ?? new Date((clock += 1000)).toISOString();
        await db.query(
          "select public.record_bonus_rainbow($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz, 60, 4::smallint)",
          [p.sessionId, p.device_id, p.device_token, guessNumber, JSON.stringify(bonusWords), correct, at]
        );
      }
      const bonusCount = async (p: Played) =>
        (
          await db.query<{ n: number }>(
            "select count(*)::int as n from public.guess_events where game_session_id = $1 and attempt_type = 'bonus_rainbow'",
            [p.sessionId]
          )
        ).rows[0].n;

      type Luck = { status: string; reason?: string; eligible_players?: number; same_path?: number; ceiling?: number; min_players?: number };
      async function luck(id: Identity, pid = puzzleId): Promise<Luck> {
        const r = await db.query<{ r: Luck }>("select public.get_luck_report($1, $2, $3) as r", [
          pid, id.device_id, id.device_token,
        ]);
        return r.rows[0].r;
      }

      // ---- ordering and normalization -------------------------------------
      const a = await play([Y, G, B, R]);
      // Same guesses, words tapped in another order and in lower case.
      const b = await play([[...Y].reverse().map((w) => w.toLowerCase()), [G[2], G[0], G[3], G[1]], B, R]);
      // Same four guesses, different ORDER of guesses: a different path.
      const c = await play([G, Y, B, R]);
      const d = await play([W[0], Y, G, B, R]);
      const e = await play([Y, W[0], W[1], W[2], W[3]]);
      expect([a, b, c, d, e].every((p) => p.official), "every first attempt should be official");

      let r = await luck(a);
      expect(r.status === "ok", `luck(a) status ${r.status}`);
      expect(r.eligible_players === 5, `eligible_players = ${r.eligible_players}, expected 5`);
      expect(r.same_path === 2, `word order within a guess must not matter: same_path = ${r.same_path}, expected 2`);
      expect(r.ceiling === 5000 && r.min_players === 500, `ceiling/min_players = ${r.ceiling}/${r.min_players}`);
      r = await luck(c);
      expect(r.same_path === 1, `guess order must matter: same_path = ${r.same_path}, expected 1`);
      r = await luck(e);
      expect(r.status === "ok" && r.same_path === 1, "a loss has a path too");

      // ---- replays and bad credentials ------------------------------------
      const replay = await play([Y, G, B, R], c);
      expect(!replay.official, "a replay by the same player must not be official");
      r = await luck(c);
      expect(r.eligible_players === 5 && r.same_path === 1, `a replay must not count: ${JSON.stringify(r)}`);
      r = await luck({ device_id: a.device_id, device_token: "not-the-token" });
      expect(r.status === "no_session", `a wrong device token must find nothing, got ${r.status}`);

      // ---- the post-game Rainbow prompt updates the path -------------------
      const rainbowWords = [Y[0], G[0], B[0], R[0]];
      const f = await play([Y, G, B, R]);
      r = await luck(a);
      expect(r.same_path === 3, `f matches a before its Rainbow: same_path = ${r.same_path}, expected 3`);
      await bonus(f, f.guesses + 1, rainbowWords, true);
      r = await luck(f);
      expect(r.same_path === 1, `finding the Rainbow later must change f's path: same_path = ${r.same_path}`);
      r = await luck(a);
      expect(r.same_path === 2, `and a is back to 2, got ${r.same_path}`);

      // One prompt answer per Full game. h answers wrong, sees the Rainbow
      // revealed, then (a refresh, another device) enters the revealed right
      // answer — proposing the same guess number again, as a reloaded page
      // does. It is refused: no second row, and no Rainbow found.
      const wrongRainbow = [Y[1], G[1], B[1], R[1]];
      const h = await play([Y, G, B, R]);
      await bonus(h, h.guesses + 1, wrongRainbow, false);
      await bonus(h, h.guesses + 1, rainbowWords, true);
      expect((await bonusCount(h)) === 1, `a second answer must be refused, found ${await bonusCount(h)} prompt rows`);
      const hRow = await db.query<{ found: boolean; source: string | null; attempted: boolean }>(
        "select found_rainbow as found, rainbow_source as source, bonus_rainbow_attempted as attempted from public.game_sessions where id = $1",
        [h.sessionId]
      );
      expect(
        hRow.rows[0].found === false && hRow.rows[0].source === null && hRow.rows[0].attempted === true,
        `re-entering the revealed answer must earn nothing: ${JSON.stringify(hRow.rows[0])}`
      );
      const j = await play([Y, G, B, R]);
      await bonus(j, j.guesses + 1, wrongRainbow, false);
      await bonus(j, j.guesses + 2, rainbowWords, true);
      r = await luck(h);
      expect(r.same_path === 2, `h and j both have exactly one wrong answer, same_path = ${r.same_path}`);

      // A different second wrong answer is refused too, so k's path is the
      // same one-wrong-answer path as h, j and l.
      const otherWrong = [Y[2], G[2], B[2], R[2]];
      const k = await play([Y, G, B, R]);
      await bonus(k, k.guesses + 1, wrongRainbow, false);
      await bonus(k, k.guesses + 1, otherWrong, false);
      const l = await play([Y, G, B, R]);
      await bonus(l, l.guesses + 1, wrongRainbow, false);
      expect((await bonusCount(k)) === 1, `k's second answer must be refused, found ${await bonusCount(k)}`);
      r = await luck(l);
      expect(r.same_path === 4, `h, j, k and l share one path, same_path(l) = ${r.same_path}`);

      // A repeated save of the SAME submission (a network retry) is stored once.
      const retryAt = "2026-06-12T13:00:00.000Z";
      const m = await play([Y, G, B, R]);
      await bonus(m, m.guesses + 1, wrongRainbow, false, retryAt);
      await bonus(m, m.guesses + 1, wrongRainbow, false, retryAt);
      expect((await bonusCount(m)) === 1, `a retried save must not duplicate, found ${await bonusCount(m)}`);
      r = await luck(m);
      expect(r.same_path === 5, `m (one wrong answer) joins h, j, k and l, same_path = ${r.same_path}`);

      // A Rainbow found during play leaves nothing to answer afterwards.
      const n = await play([Y, G, rainbowWords, B, R]);
      await db.query("update public.game_sessions set found_rainbow = true, rainbow_source = 'in_game', rainbow_solve_index = 2 where id = $1", [n.sessionId]);
      await bonus(n, n.guesses + 1, rainbowWords, true);
      expect((await bonusCount(n)) === 0, `an in-game find must refuse a prompt answer, found ${await bonusCount(n)}`);

      // ---- the Mini boundary: nothing in these migrations reaches a Mini ----
      // A Mini's prompt is saved exactly as before (the browser's guess
      // number, a clash ignored, no server_numbered, no one-answer rule), it
      // gets no crowd report and no Luck — just as on the live site, where
      // neither report function exists yet.
      const miniRow = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = 'mini'",
        [MINI_RAINBOW.date]
      );
      const miniId = await newIdentity();
      const miniSession = await db.query<{ id: string }>(
        "select public.create_game_session($1, $2, $3, 'daily_home') as id",
        [miniRow.rows[0].id, miniId.device_id, miniId.device_token]
      );
      await db.query(
        `select public.finalize_game_session($1, $2, $3, true, 0, 30, false, null, '["green","blue","red"]'::jsonb, false, '', true, null)`,
        [miniSession.rows[0].id, miniId.device_id, miniId.device_token]
      );
      const miniPlayed: Played = { ...miniId, sessionId: miniSession.rows[0].id, official: true, guesses: 3 };
      await bonus(miniPlayed, 4, ["X1", "X2", "X3"], false);
      await bonus(miniPlayed, 4, ["X4", "X5", "X6"], false);
      await bonus(miniPlayed, 5, ["X7", "X8", "X9"], false);
      const miniRows = await db.query<{ n: number; numbered: number }>(
        `select count(*)::int as n, count(*) filter (where server_numbered)::int as numbered
           from public.guess_events where game_session_id = $1 and attempt_type = 'bonus_rainbow'`,
        [miniPlayed.sessionId]
      );
      expect(
        miniRows.rows[0].n === 2 && miniRows.rows[0].numbered === 0,
        `a Mini prompt must save as before (clash ignored, later number kept, unmarked): ${JSON.stringify(miniRows.rows[0])}`
      );
      const miniReport = await db.query<{ report: unknown }>("select public.get_puzzle_report($1) as report", [miniRow.rows[0].id]);
      expect(miniReport.rows[0].report === null, `a Mini must get no crowd report, got ${JSON.stringify(miniReport.rows[0].report)}`);
      const miniLuck = await luck(miniId, miniRow.rows[0].id);
      expect(miniLuck.status === "unsupported", `a Mini must get no Luck, got ${miniLuck.status}`);
      const fullReport = await db.query<{ report: { total_players: number } | null }>(
        "select public.get_puzzle_report($1) as report",
        [puzzleId]
      );
      expect((fullReport.rows[0].report?.total_players ?? 0) > 0, "the regular game must still get its crowd report");
      const numbered = await db.query<{ ok: boolean }>(
        `select bool_and(coalesce(g.server_numbered, false)) as ok
           from public.guess_events g join public.game_sessions s on s.id = g.game_session_id
          where g.attempt_type = 'bonus_rainbow' and s.format = 'full'`
      );
      expect(numbered.rows[0].ok === true, "every Full prompt row saved by the function must be marked server_numbered");
      r = await luck(a);
      expect(r.eligible_players === 12, `eligible_players = ${r.eligible_players}, expected 12`);

      // ---- sessions that must never count ---------------------------------
      const admin = await db.query<{ user_id: string }>(
        "select user_id from public.user_roles where role = 'admin' limit 1"
      );
      const adminId = admin.rows[0].user_id;
      // Sessions written straight into the table (this is a throwaway
      // in-process database) still have to name a real device: the baseline
      // gave game_sessions.device_id a foreign key to device_identities.
      async function ensureDevice(deviceId: string) {
        await db.query(
          "insert into public.device_identities (device_id, token_hash) values ($1, 'verify-db') on conflict (device_id) do nothing",
          [deviceId]
        );
      }
      async function insertSession(opts: {
        userId?: string | null;
        deviceId: string;
        untyped?: boolean;
        numbers?: number[];
        oldStylePrompt?: boolean;
      }) {
        await ensureDevice(opts.deviceId);
        const s = await db.query<{ id: string }>(
          `insert into public.game_sessions
             (puzzle_id, user_id, device_id, status, won, mistakes, completed_at, is_official, format, solve_order)
           values ($1, $2, $3, 'won', true, 0, now(), true, 'full', '["orange","green","blue","red"]'::jsonb)
           returning id`,
          [puzzleId, opts.userId ?? null, opts.deviceId]
        );
        const numbers = opts.numbers ?? [1, 2, 3, 4];
        for (const [i, g] of [Y, G, B, R].entries()) {
          await db.query(
            `insert into public.guess_events (game_session_id, guess_number, words, correct, attempt_type)
             values ($1, $2, $3::jsonb, true, $4)`,
            [s.rows[0].id, numbers[i], JSON.stringify(g), opts.untyped ? null : "normal"]
          );
        }
        if (opts.oldStylePrompt) {
          // A prompt try saved under the old numbering: no server_numbered
          // mark, so a later try may have been dropped without a trace.
          await db.query(
            `insert into public.guess_events (game_session_id, guess_number, words, correct, attempt_type)
             values ($1, 5, $2::jsonb, false, 'bonus_rainbow')`,
            [s.rows[0].id, JSON.stringify(wrongRainbow)]
          );
        }
      }
      await insertSession({ userId: adminId, deviceId: "admin-device" });
      await insertSession({ deviceId: "legacy-device", untyped: true });
      await insertSession({ deviceId: "unknown" });
      await insertSession({ deviceId: "gappy-device", numbers: [1, 2, 4, 5] });
      await insertSession({ deviceId: "old-prompt-device", oldStylePrompt: true });
      // A "loss" with three categories solved cannot happen in play (the only
      // words left would be the last category, which is then correct), so a
      // row that says so is misrecorded and must not count.
      await ensureDevice("three-solved-loss");
      const misrecorded = await db.query<{ id: string }>(
        `insert into public.game_sessions
           (puzzle_id, device_id, status, won, mistakes, completed_at, is_official, format, solve_order)
         values ($1, 'three-solved-loss', 'lost', false, 4, now(), true, 'full', '["orange","green","blue"]'::jsonb)
         returning id`,
        [puzzleId]
      );
      for (const [i, g] of [Y, G, B, W[0], W[1], W[2], W[3]].entries()) {
        await db.query(
          `insert into public.guess_events (game_session_id, guess_number, words, correct, attempt_type)
           values ($1, $2, $3::jsonb, $4, 'normal')`,
          [misrecorded.rows[0].id, i + 1, JSON.stringify(g), i < 3]
        );
      }
      r = await luck(a);
      expect(
        r.eligible_players === 12,
        `admin, legacy, 'unknown', gapped, old-style prompt and three-solved "loss" sessions must not count: ${r.eligible_players}`
      );
      await actAs(db, adminId);
      r = await luck({ device_id: "", device_token: "" });
      expect(r.status === "not_eligible" && r.reason === "admin", `admin's own report: ${JSON.stringify(r)}`);
      await actAs(db, null);

      // ---- Full only -------------------------------------------------------
      const mini = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = 'mini'",
        [MINI_RAINBOW.date]
      );
      r = await luck(a, mini.rows[0].id);
      expect(r.status === "unsupported", `a Mini must not get a Luck report, got ${r.status}`);

      // ---- the ceiling is stable per puzzle --------------------------------
      await db.query(
        "insert into public.luck_score_ceilings (effective_from, ceiling) values (($1::date + 1), 50000)",
        [FULL_CLASSIC.date]
      );
      r = await luck(a);
      expect(r.ceiling === 5000, `a ceiling raised AFTER the puzzle's date must not change it, got ${r.ceiling}`);
      await db.query(
        "insert into public.luck_score_ceilings (effective_from, ceiling) values ($1::date, 20000)",
        [FULL_CLASSIC.date]
      );
      r = await luck(a);
      expect(r.ceiling === 20000, `a ceiling effective on the puzzle's date applies, got ${r.ceiling}`);
      await db.query("delete from public.luck_score_ceilings where effective_from >= $1::date", [FULL_CLASSIC.date]);

      // ---- 500 eligible players --------------------------------------------
      // 488 more perfect Yellow→Red solves, written straight into the tables
      // (this is an in-process throwaway database) to reach exactly 500.
      await db.query(
        `insert into public.device_identities (device_id, token_hash)
         select 'bulk-' || n, 'verify-db' from generate_series(1, 488) as n
         on conflict (device_id) do nothing`
      );
      await db.query(
        `with s as (
           insert into public.game_sessions
             (puzzle_id, device_id, status, won, mistakes, completed_at, is_official, format)
           select $1, 'bulk-' || n, 'won', true, 0, now(), true, 'full'
             from generate_series(1, 488) as n
           returning id
         )
         insert into public.guess_events (game_session_id, guess_number, words, correct, attempt_type)
         select s.id, x.n, x.words, true, 'normal'
           from s
          cross join (values (1, $2::jsonb), (2, $3::jsonb), (3, $4::jsonb), (4, $5::jsonb)) as x(n, words)`,
        [puzzleId, JSON.stringify(Y), JSON.stringify(G), JSON.stringify(B), JSON.stringify(R)]
      );
      r = await luck(a);
      expect(r.eligible_players === 500, `eligible_players = ${r.eligible_players}, expected 500`);
      expect(r.same_path === 490, `same_path = ${r.same_path}, expected 490 (a, b and the 488)`);
      r = await luck(f);
      expect(r.same_path === 1, `f's Rainbow path is still unique among 500, got ${r.same_path}`);
    },
  },
  {
    name: "every fixture puzzle is stored with the right shape",
    async run(db) {
      for (const fixture of OFFICIAL_PUZZLES) {
        const rows = await db.query<{
          id: string;
          format: string;
          is_published: boolean;
          groups: number;
          words: number;
        }>(
          `select p.id, p.format, p.is_published,
                  count(g.id)::int as groups,
                  coalesce(sum(array_length(g.words, 1)), 0)::int as words
             from public.puzzles p
             left join public.puzzle_groups g on g.puzzle_id = p.id
            where p.date = $1 and p.format = $2
            group by p.id`,
          [fixture.date, fixture.format]
        );
        expect(rows.rows.length === 1, `expected exactly one ${fixture.format} puzzle on ${fixture.date}`);
        const row = rows.rows[0];
        const expectedGroups = fixture.groups.length;
        const expectedWords = fixture.groups.reduce((n, g) => n + g.words.length, 0);
        expect(row.groups === expectedGroups, `${fixture.key}: ${row.groups} groups, expected ${expectedGroups}`);
        expect(row.words === expectedWords, `${fixture.key}: ${row.words} words, expected ${expectedWords}`);
        expect(row.is_published === fixture.isPublished, `${fixture.key}: is_published mismatch`);
      }
    },
  },
  {
    name: "Rainbow herrings are the right size for their format",
    async run(db) {
      const rows = await db.query<{ title: string; herring: string[] | null; format: string }>(
        "select title, rainbow_herring as herring, format from public.puzzles order by date, format"
      );
      const byTitle = new Map(rows.rows.map((r) => [r.title, r]));
      const full = byTitle.get(FULL_RAINBOW.title);
      const mini = byTitle.get(MINI_RAINBOW.title);
      expect(full?.herring?.length === 4, "the Full Rainbow fixture must store four Rainbow answers");
      expect(mini?.herring?.length === 3, "the Mini Rainbow fixture must store three Rainbow answers");
      expect(mini?.format === "mini", "the Mini Rainbow fixture must be stored as format 'mini'");
    },
  },
  {
    name: "every answer was stored uppercase",
    async run(db) {
      const rows = await db.query<{ word: string }>(
        `select unnest(words) as word from public.puzzle_groups`
      );
      const wrong = rows.rows.map((r) => r.word).filter((w) => w !== w.toUpperCase());
      expect(wrong.length === 0, `answers stored in mixed case: ${wrong.join(", ")}`);
    },
  },
  {
    name: "each puzzle has exactly one version, and a re-save mints none",
    async run(db) {
      const before = await db.query<{ n: number }>("select count(*)::int as n from public.puzzle_versions");
      expect(before.rows[0].n === OFFICIAL_PUZZLES.length, "expected one version per seeded puzzle");

      // Re-saving identical content must NOT create a version. This is the
      // exact behaviour the Admin browser test asserts through the UI; it is
      // cheaper and more precise to also pin it here.
      const { officialContent, officialMetadata } = await import("../fixtures/payloads.ts");
      const admin = await db.query<{ user_id: string }>(
        "select user_id from public.user_roles where role = 'admin' limit 1"
      );
      await actAs(db, admin.rows[0].user_id);
      const target = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = $2",
        [FULL_RAINBOW.date, FULL_RAINBOW.format]
      );
      const again = await db.query<{ result: { created_version: boolean } }>(
        "select public.admin_save_puzzle($1::uuid, $2::jsonb, $3::jsonb) as result",
        [
          target.rows[0].id,
          JSON.stringify(officialMetadata(FULL_RAINBOW)),
          JSON.stringify(officialContent(FULL_RAINBOW)),
        ]
      );
      expect(
        again.rows[0].result.created_version === false,
        "an unchanged re-save created a new puzzle version"
      );
      const after = await db.query<{ n: number }>("select count(*)::int as n from public.puzzle_versions");
      expect(after.rows[0].n === before.rows[0].n, "puzzle_versions grew on an unchanged re-save");
    },
  },
  {
    name: "a gameplay change DOES mint a new version",
    async run(db) {
      const { officialContent, officialMetadata } = await import("../fixtures/payloads.ts");
      const admin = await db.query<{ user_id: string }>(
        "select user_id from public.user_roles where role = 'admin' limit 1"
      );
      await actAs(db, admin.rows[0].user_id);
      const target = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = $2",
        [MINI_RAINBOW.date, MINI_RAINBOW.format]
      );
      const edited = {
        ...MINI_RAINBOW,
        groups: MINI_RAINBOW.groups.map((g, i) =>
          i === 0 ? { ...g, category: `${g.category} (edited)` } : g
        ),
      };
      const result = await db.query<{ result: { created_version: boolean; version_number: number } }>(
        "select public.admin_save_puzzle($1::uuid, $2::jsonb, $3::jsonb) as result",
        [
          target.rows[0].id,
          JSON.stringify(officialMetadata(MINI_RAINBOW)),
          JSON.stringify(officialContent(edited)),
        ]
      );
      expect(result.rows[0].result.created_version === true, "a real content change minted no new version");
      expect(result.rows[0].result.version_number === 2, "the edited puzzle should be at Version 2");
    },
  },
  {
    name: "the admin gate actually refuses a non-admin",
    async run(db) {
      const { officialContent, officialMetadata } = await import("../fixtures/payloads.ts");
      const player = await db.query<{ id: string }>("select id from auth.users where email = $1", [
        ACCOUNTS.player.email,
      ]);
      await actAs(db, player.rows[0].id);
      let refused = false;
      try {
        await db.query("select public.admin_save_puzzle(null, $1::jsonb, $2::jsonb)", [
          JSON.stringify({ ...officialMetadata(FULL_RAINBOW), date: "2026-07-01" }),
          JSON.stringify(officialContent(FULL_RAINBOW)),
        ]);
      } catch (error) {
        refused = /admin role required/i.test(String(error));
      }
      expect(refused, "a non-admin was able to save a puzzle");
      await actAs(db, null);
    },
  },
  {
    name: "the public custom puzzle is readable by its share id",
    async run(db) {
      const rows = await db.query<{ share_id: string; short_code: string | null; title: string }>(
        "select share_id, short_code, title from public.custom_puzzles"
      );
      expect(rows.rows.length === 1, "expected exactly one seeded custom puzzle");
      expect(rows.rows[0].title === CUSTOM_PUBLIC.title, "custom puzzle title mismatch");
      expect(!!rows.rows[0].share_id, "custom puzzle has no share id");
    },
  },
  {
    // Staging smoke case S6, as a schema invariant: after the person changes
    // their email at the shared provider, GoTrue refreshes the identity on
    // the next sign-in and leaves auth.users.email untouched. Rainbow must
    // report the identity's address, keep the same global link, create no
    // second account and move no history.
    name: "an email changed at the shared provider is the account's current email; link and ownership unchanged (S6)",
    async run(db) {
      const player = await db.query<{ id: string }>("select id from auth.users where email = $1", [ACCOUNTS.player.email]);
      const uid = player.rows[0].id;
      const before = await db.query<{ global_user_id: string; email: string }>(
        "select global_user_id, public.account_email(user_id) as email from public.accounts where user_id = $1",
        [uid]
      );
      expect(before.rows[0]?.email === ACCOUNTS.player.email, "the seeded account should start with its sign-up email");

      // A game the account owns, so ownership can be checked afterwards.
      const device = await db.query<{ device_id: string; device_token: string }>("select * from public.create_device_identity()");
      const puzzle = await db.query<{ id: string }>("select id from public.puzzles where is_published and format = 'full' limit 1");
      await actAs(db, uid);
      const session = await db.query<{ id: string | null }>("select public.create_game_session($1, $2, $3, 'daily') as id", [
        puzzle.rows[0].id,
        device.rows[0].device_id,
        device.rows[0].device_token,
      ]);
      await actAs(db, null);
      expect(!!session.rows[0].id, "the account could not start a game before the change");

      const renamed = "e2e-player-renamed@rainbow.test";
      await db.query(
        "update auth.identities set identity_data = identity_data || jsonb_build_object('email', $2::text), updated_at = now() where user_id = $1 and provider = 'custom:platform'",
        [uid, renamed]
      );

      await actAs(db, uid);
      const ensured = await db.query<{ outcome: string; global_user_id: string; email: string }>("select * from public.ensure_account()");
      const mine = await db.query<{ email: string }>("select email from public.my_account()");
      await actAs(db, null);
      expect(ensured.rows[0].outcome === "ok", "ensure_account() refused the renamed account");
      expect(ensured.rows[0].email === renamed, `ensure_account() reported ${ensured.rows[0].email}, not the identity's ${renamed}`);
      expect(mine.rows[0].email === renamed, `my_account() reported ${mine.rows[0].email}, not the identity's ${renamed}`);
      expect(ensured.rows[0].global_user_id === before.rows[0].global_user_id, "the global identity link changed with the email");

      const linked = await db.query<{ n: number }>("select count(*)::int as n from public.accounts where global_user_id = $1", [before.rows[0].global_user_id]);
      expect(linked.rows[0].n === 1, "a second Rainbow account appeared for the same shared identity");
      const stale = await db.query<{ email: string }>("select email from auth.users where id = $1", [uid]);
      expect(stale.rows[0].email === ACCOUNTS.player.email, "this check models GoTrue: auth.users.email must have stayed stale");
      const owned = await db.query<{ user_id: string | null }>("select user_id from public.game_sessions where id = $1", [session.rows[0].id]);
      expect(owned.rows[0].user_id === uid, "history ownership moved with the email change");

      // The admin lookup finds the account by its CURRENT address only.
      const admin = await db.query<{ id: string }>("select id from auth.users where email = $1", [ACCOUNTS.admin.email]);
      await actAs(db, admin.rows[0].id);
      const byNew = await db.query<{ user_id: string }>("select user_id from public.admin_find_account($1)", [renamed]);
      const byOld = await db.query<{ user_id: string }>("select user_id from public.admin_find_account($1)", [ACCOUNTS.player.email]);
      await actAs(db, null);
      expect(byNew.rows[0]?.user_id === uid, "admin_find_account() did not find the account by its current email");
      expect(byOld.rows.length === 0, "admin_find_account() still matched the stale auth.users.email");
    },
  },
  {
    // Staging smoke case S7: delete, then the next sign-in with the same
    // shared identity. GoTrue makes a NEW auth user for the subject (the old
    // row is gone) carrying whatever email the provider reports now; Rainbow
    // makes exactly one clean, empty account for it, and the deleted
    // account's games stay anonymised.
    name: "delete, then sign in again with the same shared identity: one clean new account (S7)",
    async run(db) {
      const backend = pgliteSeedBackend(db);
      const globalUserId = "user_VERIFYDELETE0000000000000";
      const first = await backend.createAccount("verify-delete@rainbow.test", "", globalUserId);

      const device = await db.query<{ device_id: string; device_token: string }>("select * from public.create_device_identity()");
      const puzzle = await db.query<{ id: string }>("select id from public.puzzles where is_published and format = 'full' limit 1");
      await actAs(db, first);
      const session = await db.query<{ id: string | null }>("select public.create_game_session($1, $2, $3, 'daily') as id", [
        puzzle.rows[0].id,
        device.rows[0].device_id,
        device.rows[0].device_token,
      ]);
      await actAs(db, null);
      expect(!!session.rows[0].id, "the throwaway account could not start a game");

      await db.query("select public.delete_local_account($1)", [first]);
      const userGone = await db.query<{ n: number }>("select count(*)::int as n from auth.users where id = $1", [first]);
      expect(userGone.rows[0].n === 0, "the auth user survived deletion");
      const accountGone = await db.query<{ n: number }>("select count(*)::int as n from public.accounts where global_user_id = $1", [globalUserId]);
      expect(accountGone.rows[0].n === 0, "the accounts row survived deletion");
      const orphan = await db.query<{ user_id: string | null; device_id: string | null }>("select user_id, device_id from public.game_sessions where id = $1", [session.rows[0].id]);
      expect(orphan.rows.length === 1 && orphan.rows[0].user_id === null && orphan.rows[0].device_id === null, "the deleted account's game was not kept anonymised");

      const second = await backend.createAccount("verify-delete-renamed@rainbow.test", "", globalUserId);
      expect(second !== first, "the re-sign-in reused the deleted auth user id");
      const linked = await db.query<{ user_id: string }>("select user_id from public.accounts where global_user_id = $1", [globalUserId]);
      expect(linked.rows.length === 1 && linked.rows[0].user_id === second, "the re-sign-in did not yield exactly one account linked to the new auth user");
      await actAs(db, second);
      const mine = await db.query<{ email: string }>("select email from public.my_account()");
      const games = await db.query<{ n: number }>("select count(*)::int as n from public.game_sessions where user_id = $1", [second]);
      await actAs(db, null);
      expect(mine.rows[0].email === "verify-delete-renamed@rainbow.test", "the new account does not report the provider's current email");
      expect(games.rows[0].n === 0, "the new account inherited history it must not have");
    },
  },
  {
    name: "an account switch after import needs a fresh credential to save the next game",
    async run(db) {
      const users = await db.query<{ id: string; email: string }>(
        "select id, email from auth.users where email = any($1::text[])",
        [[ACCOUNTS.player.email, ACCOUNTS.admin.email]]
      );
      const alice = users.rows.find((user) => user.email === ACCOUNTS.player.email)!.id;
      const bob = users.rows.find((user) => user.email === ACCOUNTS.admin.email)!.id;
      const puzzle = await db.query<{ id: string }>(
        "select id from public.puzzles where date = $1 and format = 'full'", [FULL_RAINBOW.date]
      );
      const puzzleId = puzzle.rows[0].id;
      await actAs(db, null);
      const guest = (await db.query<{ device_id: string; device_token: string }>(
        "select * from public.create_device_identity()"
      )).rows[0];
      const guestSession = (await db.query<{ id: string }>(
        "select public.create_game_session($1, $2, $3, 'daily_home') as id",
        [puzzleId, guest.device_id, guest.device_token]
      )).rows[0].id;
      expect(!!guestSession, "guest session should exist before import");
      await actAs(db, alice);
      const imported = await db.query<{ outcome: string }>(
        "select * from public.import_guest_history($1, $2)", [guest.device_id, guest.device_token]
      );
      expect(imported.rows[0].outcome === "imported", "Alice must import and retire the device");

      // Bob's resolver observes the committed import while Alice's browser
      // request can still be waiting for its response.
      await actAs(db, bob);
      const resolved = await db.query<{ outcome: string }>(
        "select * from public.resolve_device_import($1, $2)", [guest.device_id, guest.device_token]
      );
      expect(resolved.rows[0].outcome === "already_decided", "Bob must see the retired decision");
      const rejected = await db.query<{ id: string | null }>(
        "select public.create_game_session($1, $2, $3, 'daily_home') as id",
        [puzzleId, guest.device_id, guest.device_token]
      );
      expect(rejected.rows[0].id === null, "a retired credential must not save Bob's game");
      const fresh = (await db.query<{ device_id: string; device_token: string }>(
        "select * from public.create_device_identity()"
      )).rows[0];
      const session = (await db.query<{ id: string }>(
        "select public.create_game_session($1, $2, $3, 'daily_home') as id",
        [puzzleId, fresh.device_id, fresh.device_token]
      )).rows[0].id;
      expect(!!session, "Bob must be able to save with the replacement credential");
      const recorded = await db.query<{ n: number }>(
        "select public.record_guess_events($1, $2, $3, $4::jsonb) as n",
        [session, fresh.device_id, fresh.device_token, JSON.stringify([{
          guess_number: 1, words: FULL_RAINBOW.groups[0].words, correct: true,
          group_name: FULL_RAINBOW.groups[0].category, guessed_at: new Date().toISOString(),
          active_time_seconds: 1, groups_solved: 0,
        }])]
      );
      expect(recorded.rows[0].n === 1, "Bob's first guess must be durable");
      const owners = await db.query<{ id: string; user_id: string }>(
        "select id, user_id from public.game_sessions where id = any($1::uuid[])", [[guestSession, session]]
      );
      expect(owners.rows.find((row) => row.id === guestSession)?.user_id === alice, "Alice must retain her imported session");
      expect(owners.rows.find((row) => row.id === session)?.user_id === bob, "Bob must own only his new session");
      await actAs(db, null);
    },
  },
  {
    // The streak counts consecutive days WON, per format (migration 0015):
    // a first win starts it at 1, a first loss at 0, and a loss followed by a
    // win the next day is a 1-day streak, never 2. Checked on the real
    // record_streak, for Full and Mini, current and max.
    name: "streaks count consecutive days won, from the first game, in Full and Mini",
    async run(db) {
      const newDevice = async () =>
        (await db.query<{ device_id: string }>("select device_id from public.create_device_identity()")).rows[0].device_id;
      const play = (device: string, won: boolean, day: string, format: string) =>
        db.query("select public.record_streak(null, $1, $2, $3, $4)", [device, won, day, format]);
      const streak = async (device: string, format: string) => {
        const r = await db.query<{ current_streak: number; longest_streak: number }>(
          "select current_streak, longest_streak from public.user_streaks where device_id = $1 and user_id is null and format = $2",
          [device, format]
        );
        expect(r.rows.length === 1, `expected one ${format} streak row for the device, found ${r.rows.length}`);
        return `${r.rows[0].current_streak}/${r.rows[0].longest_streak}`;
      };

      for (const format of ["full", "mini"]) {
        const winner = await newDevice();
        await play(winner, true, "2026-07-01", format);
        expect((await streak(winner, format)) === "1/1", `${format}: a first-game win should be streak 1, max 1 (got ${await streak(winner, format)})`);

        const loser = await newDevice();
        await play(loser, false, "2026-07-01", format);
        expect((await streak(loser, format)) === "0/0", `${format}: a first-game loss should be streak 0, max 0 (got ${await streak(loser, format)})`);

        const comeback = await newDevice();
        await play(comeback, false, "2026-07-01", format);
        await play(comeback, true, "2026-07-02", format);
        expect((await streak(comeback, format)) === "1/1", `${format}: a loss then a win the next day should be streak 1, max 1 (got ${await streak(comeback, format)})`);
        // ...and it keeps counting from there.
        await play(comeback, true, "2026-07-03", format);
        expect((await streak(comeback, format)) === "2/2", `${format}: a second consecutive win should be streak 2, max 2 (got ${await streak(comeback, format)})`);
      }

      // One device, both formats on the same day: each keeps its own streak.
      const both = await newDevice();
      await play(both, false, "2026-07-01", "full");
      await play(both, true, "2026-07-01", "mini");
      expect((await streak(both, "full")) === "0/0", "a Full first-game loss was changed by a Mini win");
      expect((await streak(both, "mini")) === "1/1", "a Mini first-game win was changed by a Full loss");
    },
  },
];

async function main(): Promise<number> {
  const db = new PGlite();
  try {
    console.log("Applying baseline + every migration to a clean in-process Postgres…");
    const plan = buildSchemaPlan({ includeSupabaseStubs: true, includeReset: false });
    await applySchemaPlan({ exec: (sql) => db.exec(sql) }, plan, (label, index, total) => {
      if (label.startsWith("migration ")) return; // one line per migration is noise
      console.log(`  [${index}/${total}] ${label}`);
    });
    console.log(`  applied ${plan.filter((s) => s.label.startsWith("migration ")).length} migrations`);

    console.log("Seeding fixtures through the application's own RPCs…");
    await seedFixtures(pgliteSeedBackend(db), {
      apiUrl: "pglite://in-process",
      log: (message) => console.log(`  ${message}`),
    });

    console.log("Checking what the seed produced…");
    for (const check of CHECKS) {
      await check.run(db);
      console.log(`  ✓ ${check.name}`);
    }

    console.log("\nSchema and fixtures verified on a real Postgres engine.\n");
    return 0;
  } finally {
    await db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`\n${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  }
);
