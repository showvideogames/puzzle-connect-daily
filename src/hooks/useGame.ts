import { mistakeBudget } from "@/lib/miniRules";
import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { Puzzle, GameState, GuessAttempt } from "@/lib/types";
import { dedupeHintMarkers } from "@/lib/hints";
import { vibrateSuccess, vibrateError, vibrateCelebration } from "@/lib/haptics";
import confetti from "canvas-confetti";
import { supabase } from "@/integrations/supabase/client";
import { finalizeGameSession } from "@/lib/gameStats";
import { buildShareGrid } from "@/lib/shareGrid";
import type { RestoredGame } from "@/lib/finishedGame";
import type { ProgressOwner } from "@/lib/progressOwner";
import { finalizeBetaPlaytest } from "@/lib/betaPlaytest";
import { submitCustomPuzzleResult } from "@/lib/customPuzzles";
import { playRainbowSound } from "@/lib/sounds";
import { trackEvent } from "@/lib/analytics";
import type { EntryContext } from "@/lib/entryContext";
import type { EventSnapshot, GuessEventInput } from "@/lib/gameSession";
import { useGameSession } from "./useGameSession";
import {
  checkpointActiveTime,
  loadProgress,
  saveProgress,
  type SavedProgress,
} from "@/lib/gameProgress";
import { pinnedContentFrom } from "@/lib/puzzleVersion";
import { createActiveTimer, type ActiveTimer } from "@/lib/activeTimer";
import {
  SOLVE_ORDER_NAME,
  formatOf,
  oneAwayThreshold,
  progressStorageId,
  rainbowHerringFor,
} from "@/lib/puzzleFormat";

// Re-exported so existing importers (Index.tsx, Archive.tsx) keep working —
// the implementations moved to lib/gameProgress.ts so that both this hook and
// the durable-session layer can read and write the same blob without an
// import cycle.
export { progressKey, hasInProgressGame, clearProgress } from "@/lib/gameProgress";

function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Legacy-progress fallback: does the restored guessHistory already contain a
// marker for this hint type? The only local evidence available for a
// progress blob saved before SavedProgress.smallHintUsed/fullHintUsed
// existed. Reflects an actual past hint reveal (addHintMarker below) —
// never inferred without that evidence.
function hintUsedInHistory(guessHistory: GuessAttempt[] | undefined, type: "small" | "full"): boolean {
  return (guessHistory ?? []).some((g) => g.isHintMarker && g.hintType === type);
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function useGame(
  puzzle: Puzzle,
  {
    isArchive = false,
    smallHintUsed = false,
    fullHintUsed = false,
    // True once the player has seen the Rainbow bonus result (found or failed).
    // With the board complete this puts hints into view-only mode.
    rainbowResolved = false,
    // How the player reached this game. Recorded once, on the durable
    // session, at creation — see lib/entryContext.ts. Defaults to the Daily
    // home route because that is the only caller that does not pass one.
    entryContext = "daily_home",
    // "official" (default): unchanged behavior — durable game_sessions,
    // official stats, streaks. "beta": the one explicit playtest-mode signal
    // (see GameBoard's betaMode prop) that reroutes every persistence path
    // below to the separate beta_playtests system and skips official-only
    // checks entirely, instead of scattering `if (isBetaPuzzle)` checks
    // through this file. "custom": a public player-created puzzle (see
    // GameBoard's customMode prop) — no durable per-guess/hint writes at
    // all, and completion writes one lightweight result row through
    // lib/customPuzzles.ts instead of finalize_game_session.
    mode = "official",
    // Whether the PLAYABLE board is on screen yet. The only thing it governs
    // is when the active-play timer starts: GameBoard shows a spinner in
    // place of the board while custom-emoji images preload, and that load is
    // not solving time. Defaults to true so every caller that doesn't
    // distinguish the two behaves exactly as before.
    boardReady = true,
    // The player whose browser progress this game reads and writes (see
    // lib/progressOwner.ts). null only outside the app's OnboardingGate.
    owner = null,
    // A finished game read back from the server because this browser holds
    // no copy of it (see lib/finishedGame.ts). The board opens already
    // finished, and nothing about it is written to this browser: it can
    // only ever be what the server says.
    restored = null,
  }: {
    isArchive?: boolean;
    smallHintUsed?: boolean;
    fullHintUsed?: boolean;
    rainbowResolved?: boolean;
    entryContext?: EntryContext;
    mode?: "official" | "beta" | "custom";
    boardReady?: boolean;
    owner?: ProgressOwner | null;
    restored?: RestoredGame | null;
  } = {}
) {
  // Reveals belong to this mounted board; their durable outcome is saved
  // immediately, independently of the animation finishing.
  const lossRevealTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => {
    lossRevealTimers.current.forEach(clearTimeout);
    lossRevealTimers.current = [];
  }, []);

  /**
   * This board's shape — grid size, category count, answers per category,
   * colour order, mistake allowance and whether a Rainbow can exist at all.
   * Every "how many" decision below reads from here instead of a literal, so
   * the same hook runs a Full 4×4 and a Mini 3×3 with no branching.
   */
  const format = useMemo(() => formatOf(puzzle), [puzzle]);

  /**
   * This puzzle's Rainbow answers, or null. Resolved through the format (see
   * rainbowHerringFor) rather than read straight off the puzzle, so a format
   * without a bonus category can never pick one up from stray row data.
   */
  const rainbowHerring = useMemo(() => rainbowHerringFor(puzzle), [puzzle]);

  /**
   * The localStorage progress key for this attempt.
   *
   * Namespaced by FORMAT and by mode — see progressStorageId in
   * lib/puzzleFormat.ts for the full key table. Two reasons the namespace is
   * explicit rather than trusting ids to differ:
   *
   * Beta play uses a different namespace than the puzzle's own id
   * (`beta:<id>`) because a Beta puzzle keeps its id when promoted to
   * Published (see the Admin status workflow) — without this, a tester's beta
   * progress blob would collide with that same puzzle's real official
   * progress blob the moment it goes live. Custom play uses `custom:<shareId>`
   * (puzzle.id IS the share id for a custom puzzle — see lib/customPuzzles.ts's
   * mapRowToPuzzle) for the same reason.
   *
   * And Mini prefixes everything with `mini:`, so a player can have today's
   * Full Daily and today's Mini Daily in progress at once, reset one without
   * touching the other, and finish both.
   *
   * A Full official game keeps the BARE puzzle id it has always used, so every
   * board already in progress resumes exactly as before. The pin mechanism
   * inside the blob (puzzleSnapshot.versionId) does the per-version resume
   * work unchanged in every case; only the storage KEY differs.
   */
  const storageId = progressStorageId(puzzle.id, format, mode, owner);

  // A game restored from the server is never written to this browser: every
  // progress write below checks this first. See lib/finishedGame.ts.
  const keepsLocalProgress = !restored;

  // Shared "checking guess" suspense: every submitted guess (correct OR
  // incorrect) first plays a staggered per-tile bounce, then holds a beat,
  // before the outcome is revealed — matching NYT Connections.
  //   CHECK_SUSPENSE_MS: covers the per-tile bounce + stagger (index.css
  //     .animate-tile-checking).
  //   CHECK_REVEAL_PAUSE_MS: a still hold AFTER the bounce so the result
  //     doesn't land the instant the movement stops.
  const CHECK_SUSPENSE_MS = 550;
  const CHECK_REVEAL_PAUSE_MS = 450;
  // Incorrect guess: how long the grid "reject" shake plays once the suspense
  // is over and the miss is revealed.
  const WRONG_SHAKE_MS = 400;

  const allWords = useMemo(
    () => puzzle.groups.flatMap((g) => g.words),
    [puzzle]
  );

  const saved = useMemo(() => {
    return restored ? null : loadProgress(storageId);
  }, [storageId, restored]);

  // Hosted completed records have no rule version. Preserve their historical
  // presentation; loss counts identify the budget, wins retain the old budget.
  const MAX_MISTAKES = restored
    ? (restored.isWon ? 4 : Math.max(format.maxMistakes, restored.mistakes))
    : mistakeBudget(puzzle, saved);
  const rulesVersion: 1 | 2 = MAX_MISTAKES === 3 ? 2 : 1;

  // Authoritative "was a hint ever revealed this session" state. The
  // smallHintUsed/fullHintUsed PROPS above are owned by the page (Index.tsx/
  // ArchivePuzzle.tsx via HintModal) and reset to false on every remount —
  // they only signal "just clicked in THIS mount." Root cause of the
  // hints_used-goes-false-after-refresh bug: nothing previously restored
  // that signal from a prior mount. These refs seed it once from the
  // persisted progress blob (falling back to scanning guessHistory for
  // pre-migration blobs — see hintUsedInHistory) and never regress once
  // true, so effectiveSmallHintUsed/effectiveFullHintUsed below stay
  // correct across refresh/resume regardless of what the fresh page-level
  // state happens to be.
  //
  // These refs are also the once-only latch for each hint type: a reveal is
  // recorded only while its ref is false, and the ref flips true in the same
  // tick. Reopening, remounting, repeated clicks or a restored blob can
  // therefore never record (or add a share marker for) the same hint twice.
  const smallHintRevealedRef = useRef(
    !!saved?.smallHintUsed || hintUsedInHistory(saved?.guessHistory, "small") || !!restored?.smallHintUsed
  );
  const fullHintRevealedRef = useRef(
    !!saved?.fullHintUsed || hintUsedInHistory(saved?.guessHistory, "full") || !!restored?.fullHintUsed
  );
  // This playthrough's identity (see SavedProgress.runId).
  const runIdRef = useRef<string>(saved?.runId ?? crypto.randomUUID());
  const [, setHintRevealVersion] = useState(0);
  const effectiveSmallHintUsed = smallHintRevealedRef.current;
  const effectiveFullHintUsed = fullHintRevealedRef.current;

  const [shuffledWords, setShuffledWords] = useState(() => {
    if (saved) return saved.shuffledWords;
    // A finished board has no tiles left.
    if (restored) return [];
    if (puzzle.wordOrder && puzzle.wordOrder.length > 0) {
      const wordSet = new Set(allWords);
      const isValid = puzzle.wordOrder.every(w => wordSet.has(w));
      if (isValid) return puzzle.wordOrder;
    }
    return shuffleArray(allWords);
  });

  const [tileColors, setTileColors] = useState<Record<string, string | null>>(() => {
    return saved?.tileColors ?? {};
  });

  const [state, setState] = useState<GameState>(() => {
    if (restored) {
      return {
        puzzleId: puzzle.id,
        solvedGroups: restored.solvedGroups,
        mistakes: restored.mistakes,
        maxMistakes: MAX_MISTAKES,
        selectedWords: [],
        isComplete: true,
        isWon: restored.isWon,
        guessHistory: restored.guessHistory,
        gotRainbow: restored.gotRainbow,
        rainbowSolveIndex: restored.rainbowSolveIndex,
      };
    }
    if (saved) {
      const solvedGroups = saved.finalSolvedGroups ?? saved.solvedGroups;
      return {
        puzzleId: puzzle.id,
        solvedGroups,
        mistakes: saved.mistakes,
        maxMistakes: MAX_MISTAKES,
        selectedWords: [],
        isComplete: saved.isComplete ?? false,
        isWon: saved.isWon ?? false,
        guessHistory: dedupeHintMarkers(saved.guessHistory),
        gotRainbow: saved.gotRainbow,
        rainbowSolveIndex: saved.rainbowSolveIndex ?? null,
      };
    }

    return {
      puzzleId: puzzle.id,
      solvedGroups: [],
      mistakes: 0,
      maxMistakes: MAX_MISTAKES,
      selectedWords: [],
      isComplete: false,
      isWon: false,
      guessHistory: [],
      gotRainbow: false,
      rainbowSolveIndex: null,
    };
  });


  const [shaking, setShaking] = useState(false);
  const [lastRevealedGroup, setLastRevealedGroup] = useState<number | null>(null);
  // A group that's already in solvedGroups (for scoring/bar-rendering
  // purposes) but whose tiles should still show in the interactive grid —
  // GameBoard holds this while it runs its own solve animation,
  // then calls releaseRevealHold() once that finishes. Scoring/stats timing
  // is unaffected: this only delays when the tiles visually leave the grid.
  const [revealHoldGroupIdx, setRevealHoldGroupIdx] = useState<number | null>(null);
  // Puts the board's words into the given reading order. GameBoard's solve
  // animation uses it to gather a just-solved category into the top row
  // before that row becomes the solved bar (see lib/solveAnimation.ts). Words
  // not named in `order` keep their relative place after it.
  const setWordOrder = useCallback((order: string[]) => {
    setShuffledWords((prev) => {
      const named = new Set(order);
      return [...order.filter((w) => prev.includes(w)), ...prev.filter((w) => !named.has(w))];
    });
  }, []);
  const releaseRevealHold = useCallback(() => {
    setRevealHoldGroupIdx((heldIdx) => {
      if (heldIdx !== null) {
        const words = puzzle.groups[heldIdx]?.words ?? [];
        setShuffledWords((prev) => prev.filter((w) => !words.includes(w)));
      }
      return null;
    });
  }, [puzzle]);
  // The 4 tiles currently mid "checking guess" suspense animation (shared by
  // correct and incorrect guesses). The ref mirrors it so the action guards
  // below stay correct without re-creating callbacks on every check.
  const [checkingWords, setCheckingWords] = useState<string[]>([]);
  const checkingRef = useRef(false);
  const [oneAway, setOneAway] = useState(false);
  const [almostRainbow, setAlmostRainbow] = useState(false);
  const [alreadyGuessed, setAlreadyGuessed] = useState<"plain" | "oneaway" | null>(null);
  const [rainbowWords, setRainbowWords] = useState<string[]>(
    saved?.rainbowWords ?? (restored?.gotRainbow ? (rainbowHerringFor(puzzle) ?? []) : [])
  );
  const [showRainbowPopup, setShowRainbowPopup] = useState(false);
  const [matchedWords, setMatchedWords] = useState<string[]>([]);
  const [draggedWord, setDraggedWord] = useState<string | null>(null);

  /**
   * The ONE active-play timer for this puzzle attempt.
   *
   * Seeded from the restored progress blob (0 for a brand-new puzzle, or a
   * legacy blob saved before activeTimeSeconds existed — never guessed at,
   * never reconstructed), then banked onto across every subsequent mount, so
   * the value sent to finalizeGameSession is genuinely cumulative across
   * refresh and resume rather than resetting per mount.
   *
   * Created lazily, ONCE per mount-lifetime of this hook, and stored in a ref
   * — so a re-render cannot build a second one and start it counting
   * alongside the first. A REPLAY is a cleared progress blob plus a remount
   * (see CustomPuzzle's handleReplay), which therefore reads no banked
   * seconds and legitimately starts a fresh timer at zero.
   *
   * See lib/activeTimer.ts for why this banks stretches off a monotonic
   * clock rather than subtracting a start time from `Date.now()`.
   */
  const timerRef = useRef<ActiveTimer | null>(null);
  if (timerRef.current === null) {
    timerRef.current = createActiveTimer(saved?.activeTimeSeconds ?? restored?.activeTimeSeconds ?? 0);
  }
  const timer = timerRef.current;

  /**
   * A ref-SHAPED live view of the timer.
   *
   * Every existing `activeSecondsRef.current` read — the progress saves
   * below, the durable event snapshots, GameBoard's bonus-Rainbow write —
   * keeps working untouched, and now reads the exact current total instead of
   * a value that was only as fresh as the last one-second tick.
   */
  const activeSecondsRef = useMemo(
    () => ({
      get current() {
        return timer.seconds();
      },
    }),
    [timer]
  );

  /**
   * The same number, as RENDER state, for formats that show a clock.
   *
   * Kept separate from the ref on purpose: a ref read is what persistence
   * wants (always live, never a re-render), and a state value is what the
   * display wants (re-renders once a second). One timer feeds both, so the
   * shown time and the saved time can never disagree.
   */
  const [activeSeconds, setActiveSeconds] = useState(() => timer.seconds());

  /**
   * Is the board actually on screen and playable right now?
   *
   * `boardReady` is the caller's answer to "has the playable board finished
   * loading and rendered" (GameBoard passes its image-preload gate, which
   * shows a spinner in place of the board). Counting during that spinner
   * would charge the player for a load. Visibility is the browser's answer to
   * "is this document on screen at all".
   *
   * Note what is deliberately NOT required: a first tile click. Time spent
   * staring at a freshly loaded board, working it out before touching
   * anything, is real solving time and counts.
   */
  useEffect(() => {
    // Completed or lost: bank whatever is open and stop for good. A frozen
    // timer ignores every later resume, so reopening a finished puzzle — or
    // sitting on the result screen, or playing the Rainbow bonus round —
    // cannot add to a solve time that is already final.
    if (state.isComplete) {
      timer.freeze();
      setActiveSeconds(timer.seconds());
      if (keepsLocalProgress) checkpointActiveTime(storageId, timer.seconds());
      return;
    }
    if (!boardReady) return;

    // How often the running total is checkpointed into localStorage,
    // independent of the full saveProgress() writes that already fire on
    // every real state change (guess/hint/tile color — see those call sites'
    // own activeTimeSeconds field). Those cover most cases; this only fills
    // the gap where a player spends a long stretch purely thinking — no
    // guess, no hint — and then refreshes or closes before any of those
    // fire. Cheap (localStorage only, no network) and infrequent enough not
    // to be "excessive writes" even during a long idle-but-focused stretch.
    const CHECKPOINT_INTERVAL_SECONDS = 10;
    let ticksSinceCheckpoint = 0;

    // Read the REAL current visibility rather than assuming visible: a board
    // that mounts in an already-backgrounded tab (a restored session, a
    // background reload) must not start counting.
    const isHidden = () => {
      try {
        return typeof document !== "undefined" && document.hidden;
      } catch {
        return false;
      }
    };

    if (!isHidden()) timer.resume();

    const handleVisibilityChange = () => {
      if (isHidden()) {
        timer.pause();
        // Checkpoint the instant the tab backgrounds — the moment most
        // likely to precede a refresh or close, and visibilitychange fires
        // reliably for that even when beforeunload/unload do not.
        checkpointActiveTime(storageId, timer.seconds());
      } else {
        timer.resume();
      }
      setActiveSeconds(timer.seconds());
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Drives the DISPLAY and the periodic checkpoint. It no longer drives the
    // COUNT — the elapsed time is measured from the clock, so a throttled,
    // delayed or dropped tick changes how often the number is repainted and
    // nothing about how much time it reports.
    const interval = setInterval(() => {
      setActiveSeconds(timer.seconds());
      if (!timer.running) return;
      ticksSinceCheckpoint += 1;
      if (ticksSinceCheckpoint >= CHECKPOINT_INTERVAL_SECONDS) {
        ticksSinceCheckpoint = 0;
        checkpointActiveTime(storageId, timer.seconds());
      }
    }, 1000);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      // Bank the open stretch and checkpoint it, so the seconds since the
      // last periodic/visibility checkpoint aren't lost to a React-level
      // unmount (e.g. SPA navigation away). Pausing here is also what makes a
      // remount safe: the next mount's resume() opens exactly one new
      // stretch rather than leaving two running at once.
      timer.pause();
      checkpointActiveTime(storageId, timer.seconds());
    };
  }, [state.isComplete, storageId, boardReady, timer]);

  // --- Durable session + live gameplay events ---
  // The session this attempt writes to. Resumed from the local progress blob
  // when one exists, and otherwise created lazily on the first meaningful
  // gameplay action. Nothing below runs on mount: merely opening a puzzle
  // must leave no gameplay session behind.
  const { sessionIdRef, recordGuess, recordHint } = useGameSession(
    puzzle.id,
    entryContext,
    puzzle.versionId ?? null,
    { mode, storageKey: storageId }
  );
  // A restored game belongs to the official session it was read from, so the
  // one thing still open on it — an unused post-game Rainbow answer — is
  // saved against that session, never a new one. Seeded once, on the first
  // render, before anything could read it.
  const restoredSessionSeededRef = useRef(false);
  if (!restoredSessionSeededRef.current) {
    restoredSessionSeededRef.current = true;
    if (restored?.sessionId && !sessionIdRef.current) sessionIdRef.current = restored.sessionId;
  }

  /**
   * The content of the board being played, frozen for the progress blob.
   *
   * `puzzle` here is already the RESOLVED version — the page hands this hook
   * either the current version or, for a resumed game, the earlier one that
   * was pinned (see lib/puzzleVersion.ts). So snapshotting it is always
   * truthful about what this attempt is actually being played against, and
   * re-writing the same snapshot on a resumed mount is a no-op rather than a
   * re-pin.
   *
   * null when the database carries no version id at all, which leaves the
   * blob exactly as it was before this feature existed.
   */
  const puzzleSnapshot = useMemo(() => pinnedContentFrom(puzzle), [puzzle]);

  /**
   * Game state at the moment a durable event happened.
   *
   * activeSecondsRef is the single resume-safe active-play timer, so a guess
   * and a hint recorded moments apart carry directly comparable times. No
   * idle detection, and nothing is written every second — this is only ever
   * read at the instant an event is already being persisted.
   */
  const eventSnapshot = useCallback(
    (overrides?: Partial<EventSnapshot>): EventSnapshot => ({
      activeTimeSeconds: activeSecondsRef.current,
      groupsSolved: state.solvedGroups.length,
      mistakes: state.mistakes,
      ...overrides,
    }),
    // activeSecondsRef is referentially stable for this hook's whole life
    // (a useMemo over the equally stable timer), so listing it changes
    // nothing about when this callback is rebuilt — it just says out loud
    // that the snapshot reads from it.
    [state.solvedGroups.length, state.mistakes, activeSecondsRef]
  );

  /**
   * How many real guesses have been submitted so far.
   *
   * Hint markers are synthetic guessHistory entries used for the share grid
   * and are never guess events, so they are excluded. Because this counts the
   * player's own restored history, it yields the SAME number for the same
   * guess on every mount — which is exactly what makes
   * (game_session_id, guess_number) a usable idempotency key across refresh
   * and resume.
   */
  const submittedGuessCount = useCallback(
    (history: GuessAttempt[]) => history.filter((g) => !g.isHintMarker).length,
    []
  );

  /**
   * The whole local guess history as durable guess events, for the
   * completion-time backfill.
   *
   * Numbering matches the live path exactly (position among non-hint-marker
   * entries, 1-based), so a guess already written live collides with itself
   * and is discarded rather than duplicated — the backfill only ever adds the
   * guesses that never made it to the server: a game already underway when
   * durable sessions shipped, or a live write that failed.
   *
   * `guessedAt: null` is deliberate for an entry whose real submission time
   * was never captured (a progress blob predating GuessAttempt.guessedAt).
   * The previous implementation substituted the save time there, which reads
   * as a real measurement but isn't one. An honest gap is better than an
   * invented timestamp; every other field of those guesses is genuine local
   * history and is preserved.
   *
   * groupsSolved/activeTimeSeconds cannot be reconstructed per historical
   * guess and are NOT guessed at either — the backfilled rows carry the
   * final-state snapshot only because that is the one value actually known at
   * write time, and live-written rows (the overwhelming majority) carry their
   * true per-guess snapshot.
   */
  const toGuessEventInputs = useCallback(
    (history: GuessAttempt[], snapshot: EventSnapshot): GuessEventInput[] =>
      history
        .filter((g) => !g.isHintMarker)
        .map((g, index) => ({
          guessNumber: index + 1,
          words: g.words,
          correct: g.isCorrect,
          groupName: g.isCorrect
            ? (SOLVE_ORDER_NAME[puzzle.groups[g.groupIndices?.[0]]?.difficulty] ?? null)
            : null,
          guessedAt: g.guessedAt ?? null,
          isRainbowAttempt: g.isRainbowAttempt ?? false,
          // Everything in the local guess history is an in-game board guess:
          // the post-completion bonus writes straight to the server through
          // its own path and is never replayed through this backfill.
          attemptType: "normal" as const,
          isOneAway: g.isOneAway ?? null,
          isAlmostRainbow: g.isAlmostRainbow ?? null,
          snapshot,
        })),
    [puzzle]
  );

  // --- Hint marker injection ---
  // Track previous hint-boolean values so we can detect the false→true transition
  // and insert a synthetic marker into guessHistory at the right position.
  //
  // That same transition is the ONLY place a hint event is persisted, which
  // is what keeps "revealed" and "considered" distinct: the page's hint flag
  // flips when the player clicks a specific hint in HintModal, never when the
  // modal merely opens. A resumed page restores hint state through
  // restoredSmallHintUsedRef WITHOUT touching these props, so a refresh
  // cannot replay a reveal that already happened.
  //
  // Once the whole puzzle is resolved (board complete AND the Rainbow result
  // known) the result is final: hints become view-only. A view-only reveal
  // shows the hint but writes no event, marker, flag or progress.
  //
  // A game restored from the server is view-only from the start: reading a
  // hint there records nothing, so reopening a result can never add to it.
  const hintsViewOnly =
    !!restored || (state.isComplete && (!rainbowHerring || state.gotRainbow || rainbowResolved));

  const addHintMarker = useCallback((type: "small" | "full") => {
    setState((s) => ({
      ...s,
      guessHistory: s.guessHistory.some((g) => g.isHintMarker && g.hintType === type)
        ? s.guessHistory
        : [
        ...s.guessHistory,
        { words: [], groupIndices: [], isCorrect: false, isHintMarker: true, hintType: type },
      ],
    }));
  }, []);

  /**
   * A hint reveal is a meaningful gameplay action in its own right: it
   * creates the durable session if this is the first one, so a player who
   * asks for a hint before guessing is recorded truthfully — one session, one
   * hint event, and no fabricated guess.
   */
  const persistHintReveal = useCallback(
    (type: "small" | "full") => {
      void recordHint({
        hintType: type,
        revealedAt: new Date().toISOString(),
        guessCount: submittedGuessCount(state.guessHistory),
        // null, not false, when the puzzle has no Rainbow at all — "there was
        // no Rainbow to find" must not be recorded as "hadn't found it yet".
        rainbowFound: rainbowHerring ? state.gotRainbow : null,
        snapshot: eventSnapshot(),
      });
    },
    [recordHint, submittedGuessCount, state.guessHistory, state.gotRainbow, rainbowHerring, eventSnapshot]
  );

  useEffect(() => {
    if (smallHintUsed && !smallHintRevealedRef.current && !hintsViewOnly) {
      smallHintRevealedRef.current = true;
      setHintRevealVersion((v) => v + 1);
      addHintMarker("small");
      persistHintReveal("small");
    }
  }, [smallHintUsed, hintsViewOnly, addHintMarker, persistHintReveal]);

  useEffect(() => {
    if (fullHintUsed && !fullHintRevealedRef.current && !hintsViewOnly) {
      fullHintRevealedRef.current = true;
      setHintRevealVersion((v) => v + 1);
      addHintMarker("full");
      persistHintReveal("full");
    }
  }, [fullHintUsed, hintsViewOnly, addHintMarker, persistHintReveal]);

  useEffect(() => {
    if (oneAway) setOneAway(false);
    if (almostRainbow) setAlmostRainbow(false);
  }, [state.selectedWords]);

  useEffect(() => {
    if (!keepsLocalProgress) return;
    if (state.solvedGroups.length > 0 || state.mistakes > 0 || state.guessHistory.length > 0) {
      saveProgress(storageId, {
        rulesVersion,
        solvedGroups: state.solvedGroups,
        // The reveal is presentation only. A refresh mid-animation must
        // already have the full finished board, with no timer writing later.
        ...(state.isComplete && !state.isWon ? {
          finalSolvedGroups: [...state.solvedGroups, ...puzzle.groups
            .map((g, i) => ({ idx: i, diff: g.difficulty }))
            .sort((a, b) => a.diff - b.diff)
            .map((g) => g.idx)
            .filter((i) => !state.solvedGroups.includes(i))],
        } : {}),
        mistakes: state.mistakes,
        guessHistory: state.guessHistory,
        gotRainbow: state.gotRainbow,
        rainbowSolveIndex: state.rainbowSolveIndex,
        shuffledWords,
        rainbowWords,
        isComplete: state.isComplete,
        isWon: state.isWon,
        tileColors,
        smallHintUsed: effectiveSmallHintUsed,
        fullHintUsed: effectiveFullHintUsed,
        runId: runIdRef.current,
        activeTimeSeconds: activeSecondsRef.current,
        gameSessionId: sessionIdRef.current,
        puzzleSnapshot,
      });
    }
  }, [state, shuffledWords, rainbowWords, tileColors, storageId, effectiveSmallHintUsed, effectiveFullHintUsed]);

  // Skip the very first run (mount) — otherwise merely opening a puzzle
  // would immediately persist a progress row (tileColors' own useState
  // initializer always "changes" on mount, which fires this effect once
  // regardless of the dependency array), making an untouched archived
  // puzzle indistinguishable from one the player actually started. Archive's
  // "in progress" calendar status relies on hasInProgressGame/progressKey
  // below only appearing after real interaction.
  const tileColorsMountedRef = useRef(false);
  useEffect(() => {
    if (!tileColorsMountedRef.current) {
      tileColorsMountedRef.current = true;
      return;
    }
    if (!keepsLocalProgress) return;
    const existing = loadProgress(storageId);
    saveProgress(storageId, {
      rulesVersion,
      solvedGroups: state.solvedGroups,
      mistakes: state.mistakes,
      guessHistory: state.guessHistory,
      gotRainbow: state.gotRainbow,
      rainbowSolveIndex: state.rainbowSolveIndex,
      shuffledWords,
      rainbowWords,
      isComplete: state.isComplete,
      isWon: state.isWon,
      tileColors,
      smallHintUsed: effectiveSmallHintUsed,
      fullHintUsed: effectiveFullHintUsed,
      runId: runIdRef.current,
      activeTimeSeconds: activeSecondsRef.current,
        gameSessionId: sessionIdRef.current,
        puzzleSnapshot,
      ...(existing?.finalSolvedGroups ? { finalSolvedGroups: existing.finalSolvedGroups } : {}),
    });
  }, [tileColors]);

  // game_results is no longer written from here. It is written by
  // finalize_game_session, under exactly the same condition as before —
  // official completion by a signed-in player — so the Daily Stats modal it
  // feeds keeps its current meaning, while clients lose direct write access
  // to the table.

  // Whether THIS mount's completed playthrough owns the permanent official
  // result for this puzzle+identity (see commitOfficialResult below) — null
  // until that's determined, right after completion. Exposed so GameBoard's
  // post-completion "Spot the Rainbow" bonus skips its
  // found_rainbow/rainbow_solve_index write when this playthrough is a
  // detected replay, so a replay's Rainbow find can never rewrite the real
  // official result's Rainbows Spotted outcome. Defaults to proceeding
  // (treated as official) until a replay is positively confirmed, rather
  // than blocking on the narrow window before that async check resolves.
  //
  // Belt and braces since the durable-session work: those writes now target
  // the session by id, so a replay's bonus lands on the replay's OWN row
  // rather than the official one regardless — and that row is excluded from
  // Stats by is_official anyway. This guard is kept so the protection does
  // not depend on any one of those three mechanisms holding alone.
  const isOfficialAttemptRef = useRef<boolean | null>(null);
  const [officialAttempt, setOfficialAttempt] = useState<boolean | null>(null);

  // Finalizes this completed playthrough.
  //
  // The "first completed attempt is the official record" rule is unchanged:
  // a replay must not create a second Played, must not touch the streak
  // again, and must not increment puzzle_aggregates again. What changed is
  // WHERE that decision lands. The replay's own session row genuinely
  // finished, so it is still finalized truthfully (status won/lost) — just
  // with is_official = false, which every player-facing stat filters on.
  // Leaving it parked at in_progress forever would be both a lie and a
  // corruption of abandonment analytics.
  //
  // Note the asymmetry this preserves: "a session row exists for this
  // puzzle" is NOT the same question as "an official completed attempt
  // exists" — hasOfficialResult() asks only the latter, so the player's own
  // unfinished session can never be mistaken for a prior official result and
  // block their real one from being saved.
  //
  // Shared by both the Daily and Archive completion paths below — the only
  // per-route difference is streak handling: Archive intentionally never
  // updates the Daily streak, even for its own genuine first completion
  // (existing product behavior, unchanged here — see skipStreak below).
  const commitOfficialResult = useCallback(async (
    won: boolean,
    mistakes: number,
    statsParams: Omit<
      Parameters<typeof finalizeGameSession>[0],
      "skipStreak" | "sessionId" | "entryContext"
    >
  ) => {
    if (mode === "beta") {
      // A completely separate write path — see lib/betaPlaytest.ts. Never
      // touches finalize_game_session, so nothing here can ever create an
      // official Played, streak, or aggregate for a Beta puzzle.
      await finalizeBetaPlaytest({
        puzzleId: puzzle.id,
        puzzleVersionId: puzzle.versionId ?? null,
        playtestId: sessionIdRef.current,
        won,
        mistakes,
        hintsUsed: statsParams.hintsUsed ?? false,
      });
      // Never "official" — used by GameBoard only to decide whether a
      // replay's bonus Rainbow find is safe to persist, and beta bonus
      // writes are skipped outright regardless (see GameBoard's betaMode
      // guard on canPersist).
      isOfficialAttemptRef.current = false;
      setOfficialAttempt(false);
      return;
    }

    if (mode === "custom") {
      // Another completely separate, even smaller write path — one result
      // row, once, per device (see lib/customPuzzles.ts). statsParams
      // .guessHistory is already "submitted board guesses only" (hint
      // markers and anything that isn't a real guess are filtered out by
      // toGuessEventInputs above), so its length IS total_guesses exactly as
      // the product rule defines it — no separate counting needed.
      await submitCustomPuzzleResult({
        shareId: puzzle.id,
        runId: runIdRef.current,
        won,
        totalGuesses: statsParams.guessHistory.length,
      });
      // Never "official"; sessionIdRef stays null for custom mode (see
      // useGameSession's mode==="custom" no-op), so GameBoard's bonus-
      // Rainbow persistence is already skipped via its own !!sessionId
      // check regardless of this flag.
      isOfficialAttemptRef.current = false;
      setOfficialAttempt(false);
      return;
    }

    // The database decides whether this completion is the official one, and
    // says so in its return value. The client no longer asserts it: a rule
    // enforced by whatever the client sends is not enforced, and computing it
    // inside the completing statement also closes the read-then-write race
    // that two tabs finishing at once could slip through.
    const isOfficial = await finalizeGameSession({
      ...statsParams,
      sessionId: sessionIdRef.current,
      // Only consulted by the fallback that has to create the session at
      // completion time (a legacy progress blob, or a creation that failed).
      // An existing session keeps the version it was pinned to at its first
      // meaningful action and is never re-stamped here.
      puzzleVersionId: puzzle.versionId ?? null,
      entryContext,
      skipStreak: isArchive,
    });
    isOfficialAttemptRef.current = isOfficial;
    setOfficialAttempt(isOfficial);
  }, [isArchive, sessionIdRef, entryContext, puzzle.versionId, puzzle.id, mode]);

  const setTileColor = useCallback((word: string, color: string | null) => {
    setTileColors((prev) => ({ ...prev, [word]: color }));
  }, []);

  // Marks the rainbow as found after the puzzle is already complete (the
  // "Spot the Rainbow?" bonus prompt). Records a guessHistory entry and solve
  // position just like the in-game FIRST find does, so the board and share
  // grid read from the same source of truth. This bonus is always LAST,
  // including after a loss with fewer than all regular categories solved;
  // solvedGroups.length is not itself a First/Last classification.
  // guessedAt is required rather than defaulted here: it must be captured by
  // the caller (GameBoard's handleSpotResult) at the moment the player
  // actually submitted the bonus modal, not whenever this callback happens
  // to run after that flow's own reveal delay.
  const markRainbowFound = useCallback((words: string[], guessedAt: string) => {
    setRainbowWords(words);
    setState((s) => {
      if (s.gotRainbow) return s;
      const attempt: GuessAttempt = {
        words: [...words],
        groupIndices: [],
        isCorrect: false,
        isRainbow: true,
        isRainbowAttempt: true,
        guessedAt,
      };
      return {
        ...s,
        gotRainbow: true,
        rainbowSolveIndex: s.solvedGroups.length,
        guessHistory: [...s.guessHistory, attempt],
      };
    });
  }, []);

  const clearAllColors = useCallback(() => {
    setTileColors({});
  }, []);

  const hasAnyColor = useMemo(() => {
    return Object.values(tileColors).some(Boolean);
  }, [tileColors]);

  const handleDragStart = useCallback((word: string) => {
    setDraggedWord(word);
  }, []);

  const handleDragOver = useCallback((targetWord: string) => {
    if (!draggedWord || draggedWord === targetWord) return;
    setShuffledWords((prev) => {
      const result = [...prev];
      const fromIdx = result.indexOf(draggedWord);
      const toIdx = result.indexOf(targetWord);
      if (fromIdx === -1 || toIdx === -1) return prev;
      result.splice(fromIdx, 1);
      result.splice(toIdx, 0, draggedWord);
      return result;
    });
  }, [draggedWord]);

  const handleDrop = useCallback(() => {
    setDraggedWord(null);
  }, []);

  const handleTouchDragMove = useCallback((x: number, y: number) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return;
    const tileEl = el.closest("[data-word]") as HTMLElement | null;
    if (!tileEl) return;
    const targetWord = tileEl.dataset.word;
    if (!targetWord || !draggedWord || targetWord === draggedWord) return;
    setShuffledWords((prev) => {
      const result = [...prev];
      const fromIdx = result.indexOf(draggedWord);
      const toIdx = result.indexOf(targetWord);
      if (fromIdx === -1 || toIdx === -1) return prev;
      result.splice(fromIdx, 1);
      result.splice(toIdx, 0, draggedWord);
      return result;
    });
  }, [draggedWord]);

  const handleTouchDragEnd = useCallback(() => {
    setDraggedWord(null);
  }, []);

  const toggleWord = useCallback((word: string) => {
    if (state.isComplete || checkingRef.current) return;
    setState((s) => {
      if (s.selectedWords.includes(word)) {
        return { ...s, selectedWords: s.selectedWords.filter((w) => w !== word) };
      }
      // A guess is exactly one category's worth of answers: 4 on Full, 3 on
      // Mini. Nothing here assumes four.
      if (s.selectedWords.length >= format.answersPerCategory) return s;
      return { ...s, selectedWords: [...s.selectedWords, word] };
    });
  }, [state.isComplete, format.answersPerCategory]);

  const deselectAll = useCallback(() => {
    if (checkingRef.current) return;
    setState((s) => ({ ...s, selectedWords: [] }));
  }, []);

  const shuffle = useCallback(() => {
    if (checkingRef.current) return;
    setShuffledWords((prev) => shuffleArray(prev));
  }, []);

  const getWordGroupIndex = useCallback((word: string): number => {
    for (let i = 0; i < puzzle.groups.length; i++) {
      if (puzzle.groups[i].words.includes(word)) return i;
    }
    return -1;
  }, [puzzle]);

  const playCelebrationSound = useCallback(() => {
    try {
      const settings = JSON.parse(localStorage.getItem("connections-settings") || "{}");
      if (settings.soundEnabled === false) return;
      const ctx = new AudioContext();
      const notes = [523.25, 659.25, 783.99, 1046.50];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.15);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.15 + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.15);
        osc.stop(ctx.currentTime + i * 0.15 + 0.5);
      });
    } catch {}
  }, []);

  const fireConfetti = useCallback(() => {
    const duration = 2000;
    const end = Date.now() + duration;
    const frame = () => {
      confetti({ particleCount: 3, angle: 60, spread: 55, origin: { x: 0, y: 0.7 }, colors: ['#4CAF50', '#FF9800', '#2196F3', '#E91E63'] });
      confetti({ particleCount: 3, angle: 120, spread: 55, origin: { x: 1, y: 0.7 }, colors: ['#4CAF50', '#FF9800', '#2196F3', '#E91E63'] });
      if (Date.now() < end) requestAnimationFrame(frame);
    };
    frame();
    playCelebrationSound();
  }, [playCelebrationSound]);

  // The full win celebration (confetti + melody + celebratory haptic). Kept
  // separate from the logical win so GameBoard can fire it only once the final
  // category's solve animation has finished, rather than the instant isWon flips.
  const fireWinCelebration = useCallback(() => {
    fireConfetti();
    vibrateCelebration();
  }, [fireConfetti]);

  const getSolveOrder = useCallback((solvedGroups: number[]): string[] => {
    return solvedGroups.map((groupIdx) => {
      const diff = puzzle.groups[groupIdx]?.difficulty;
      return SOLVE_ORDER_NAME[diff] ?? "unknown";
    });
  }, [puzzle]);

  const submitGuess = useCallback(() => {
    if (state.selectedWords.length !== format.answersPerCategory || state.isComplete || checkingRef.current) return;

    // Captured HERE — the moment the player actually submits — not inside
    // the setTimeout below, which only fires after the ~1s "checking guess"
    // suspense animation. That delay is presentation only; the guess itself
    // happened now.
    const guessedAt = new Date().toISOString();

    // "All but one answer of a single unsolved category" — 3 of 4 on Full,
    // 2 of 3 on Mini. Never the literal 3.
    const oneAwayCount = oneAwayThreshold(format);

    const sortedSelected = [...state.selectedWords].sort();
    const isDuplicate = state.guessHistory.some(
      (g) =>
        !g.isRainbow &&
        g.words.length === format.answersPerCategory &&
        [...g.words].sort().every((w, i) => w === sortedSelected[i])
    );
    if (isDuplicate) {
      const isOneAway = puzzle.groups.some(
        (g, idx) =>
          !state.solvedGroups.includes(idx) &&
          g.words.filter((w) => state.selectedWords.includes(w)).length === oneAwayCount
      );
      setAlreadyGuessed(isOneAway ? "oneaway" : "plain");
      setTimeout(() => setAlreadyGuessed(null), 2000);
      return;
    }

    const guessGroupIndices = state.selectedWords.map((w) => getWordGroupIndex(w));

    // Hidden rainbow/flag: the selected words are exactly the herring set.
    // rainbowHerring is already null for a format with no bonus category and
    // for a herring whose size does not match the board. Both Full and Mini
    // can carry a valid Rainbow.
    const herring = rainbowHerring;
    const isRainbowHerring =
      !!herring &&
      rainbowWords.length === 0 &&
      (() => {
        const sel = [...state.selectedWords].sort();
        const her = [...herring].sort();
        return sel.every((w, i) => w === her[i]);
      })();

    const matchedGroupIndex = puzzle.groups.findIndex(
      (g, idx) => !state.solvedGroups.includes(idx) && g.words.every((w) => state.selectedWords.includes(w))
    );
    const isCorrect = matchedGroupIndex !== -1;

    // Near-miss classification, hoisted out of the miss branch below so the
    // durable guess event can carry it too. Pure functions of the state this
    // guess was made against, so computing them here rather than after the
    // suspense delay changes nothing about the values.
    const rainbowHerringWords = rainbowHerring ?? [];
    const rainbowHits = state.selectedWords.filter((w) => rainbowHerringWords.includes(w)).length;
    const isAlmostRainbow =
      rainbowHerringWords.length > 0 &&
      rainbowWords.length === 0 &&
      rainbowHits === rainbowHerringWords.length - 1;
    const isOneAway = puzzle.groups.some(
      (g, idx) =>
        !state.solvedGroups.includes(idx) &&
        g.words.filter((w) => state.selectedWords.includes(w)).length === oneAwayCount
    );

    // ── Durable guess event, written as it happens ──
    // Persisted HERE, on submission, rather than batched at game end. A
    // player who makes six guesses and then leaves frustrated used to leave
    // no server-side trace at all; now every one of those guesses is already
    // durable. Written before the suspense animation resolves for the same
    // reason guessedAt is captured above: the delay is presentation, the
    // guess already happened.
    //
    // guess_number comes from the player's own restored history, so the same
    // guess always computes the same number across refresh and resume — which
    // is what makes the (game_session_id, guess_number) unique index an
    // effective idempotency key rather than a hope that the client won't
    // call twice.
    //
    // This is also the first-meaningful-action trigger: if no durable session
    // exists yet, recordGuess creates one.
    void recordGuess({
      guessNumber: submittedGuessCount(state.guessHistory) + 1,
      words: [...state.selectedWords],
      correct: isCorrect,
      groupName: isCorrect
        ? (SOLVE_ORDER_NAME[puzzle.groups[matchedGroupIndex].difficulty] ?? null)
        : null,
      guessedAt,
      // HEURISTIC, by shape only — one word from each category. Does not prove
      // the player intended a Rainbow guess. Preserved exactly as previously
      // defined; see GuessEventInput.isRainbowAttempt. Gated on the format
      // actually having a Rainbow, so a Mini guess (which unavoidably touches
      // all 3 categories fairly often) is never mislabelled as one.
      isRainbowAttempt: isRainbowHerring || (format.hasRainbow && new Set(guessGroupIndices).size === format.categoryCount),
      // Always "normal" here — this is the in-game board, whatever shape the
      // guess happened to take. Even the in-game Rainbow FIND is a normal
      // guess: the player submitted the herring set from the board, they did
      // not invoke the post-completion "Spot the Rainbow" flow. Only that
      // flow writes "bonus_rainbow" (see recordBonusRainbowAttempt), which is
      // what stops a Rainbow-shaped ordinary guess from ever being counted as
      // "the player tried Spot the Rainbow".
      attemptType: "normal" as const,
      isOneAway: isOneAway && !isAlmostRainbow,
      isAlmostRainbow,
      snapshot: eventSnapshot(),
    }, {
      // The session's LIVE counters, as they stand once this guess resolves —
      // distinct from the event snapshot above, which records the state the
      // guess was made against.
      //
      // game_sessions.mistakes is meant to be the player's current real
      // mistake count at all times (0 on a fresh session, 2 after two wrong
      // guesses, 4 at a formal loss), not a placeholder that only becomes true
      // at completion. That is what lets an abandoned session say how badly it
      // was going when the player walked away. Reusing the pre-guess snapshot
      // here left it trailing the real count by one after every miss.
      activeTimeSeconds: activeSecondsRef.current,
      mistakes: isCorrect || isRainbowHerring ? state.mistakes : state.mistakes + 1,
    });

    // ── Shared "checking guess" suspense ──
    // Every outcome — category, hidden rainbow/flag, or miss — first plays the
    // same staggered per-tile bounce, then holds a beat, before the result is
    // applied, so nothing gives the answer away early. Interaction is blocked
    // meanwhile via checkingRef (see the toggleWord/shuffle/deselectAll/submit
    // guards).
    checkingRef.current = true;
    setCheckingWords([...state.selectedWords]);
    const totalDelay = prefersReducedMotion() ? 0 : CHECK_SUSPENSE_MS + CHECK_REVEAL_PAUSE_MS;

    setTimeout(() => {
      checkingRef.current = false;
      setCheckingWords([]);

      // Hidden rainbow/flag reveal (no longer bypasses the suspense): the
      // selected tiles turn rainbow and the reveal curtain wipes in. These
      // tiles stay in the grid — they're still part of their own categories.
      if (isRainbowHerring) {
        const attempt: GuessAttempt = {
          words: [...state.selectedWords],
          groupIndices: guessGroupIndices,
          isCorrect: false,
          isRainbow: true,
          isRainbowAttempt: true,
          guessedAt,
        };
        setRainbowWords(state.selectedWords);
        setShowRainbowPopup(true);
        playRainbowSound();
        setTimeout(() => setShowRainbowPopup(false), 3000);
        trackEvent("rainbow_found", { source: "in_game" });
        setState((s) => ({
          ...s,
          selectedWords: [],
          gotRainbow: true,
          rainbowSolveIndex: s.solvedGroups.length,
          guessHistory: [...s.guessHistory, attempt],
        }));
        return;
      }

      if (isCorrect) {
        const groupIdx = matchedGroupIndex;
        const attempt: GuessAttempt = {
          words: [...state.selectedWords],
          groupIndices: guessGroupIndices,
          isCorrect: true,
          isRainbowAttempt: format.hasRainbow && new Set(guessGroupIndices).size === format.categoryCount,
          guessedAt,
        };

        vibrateSuccess();
        setLastRevealedGroup(groupIdx);
        // Hold this group's tiles in the grid until GameBoard's solve
        // reveal animation finishes and calls releaseRevealHold() — see
        // remainingWords above. solvedGroups/isWon/stats are unaffected by
        // this hold; it only delays when the tiles visually leave the grid.
        setRevealHoldGroupIdx(groupIdx);
        trackEvent("category_solved", { difficulty: puzzle.groups[groupIdx].difficulty });

        const newSolved = [...state.solvedGroups, groupIdx];
        // The win condition is "every category solved", and the LAST one is
        // never granted for free: the player must select and submit its
        // answers like any other. That has always been true for Full and is
        // inherited unchanged by Mini — there is no auto-solve anywhere here.
        const isWon = newSolved.length === format.categoryCount;

        setState((s) => ({
          ...s,
          solvedGroups: newSolved,
          selectedWords: [],
          isComplete: isWon || s.mistakes >= MAX_MISTAKES,
          isWon,
          guessHistory: [...s.guessHistory, attempt],
        }));

        if (isWon) {
          // NB: the win celebration (confetti/haptic) is intentionally NOT
          // fired here. GameBoard triggers fireWinCelebration() only after the
          // final category's solve animation completes, so nothing celebratory
          // appears while the last tiles are still moving. Scoring/stats/saving
          // below stay on the immediate win, exactly as before.
          const fullGuessHistory = [...state.guessHistory, attempt];
          const shareGrid = buildShareGrid(fullGuessHistory, puzzle);

          // The timer has already stopped at this win (see the isComplete
          // guard on the active-time effect), so this snapshot is the final
          // solve time — and the post-completion Rainbow bonus cannot extend
          // it.
          const winSnapshot = eventSnapshot({ groupsSolved: newSolved.length });

          const winStatsParams = {
            puzzleId: puzzle.id,
            won: true,
            mistakes: state.mistakes,
            activeTimeSeconds: activeSecondsRef.current,
            foundRainbow: state.gotRainbow,
            rainbowSolveIndex: state.rainbowSolveIndex,
            solveOrder: getSolveOrder(newSolved),
            hintsUsed: effectiveSmallHintUsed || effectiveFullHintUsed,
            shareGrid,
            guessHistory: toGuessEventInputs(fullGuessHistory, winSnapshot),
          };

          void commitOfficialResult(true, state.mistakes, winStatsParams);

          const allGroupIndices = puzzle.groups.map((_, i) => i);
          saveProgress(storageId, {
            rulesVersion,
            solvedGroups: newSolved,
            finalSolvedGroups: allGroupIndices,
            mistakes: state.mistakes,
            guessHistory: fullGuessHistory,
            gotRainbow: state.gotRainbow,
            rainbowSolveIndex: state.rainbowSolveIndex,
            shuffledWords: [],
            rainbowWords,
            isComplete: true,
            isWon: true,
            tileColors,
            smallHintUsed: effectiveSmallHintUsed,
            fullHintUsed: effectiveFullHintUsed,
            activeTimeSeconds: activeSecondsRef.current,
        gameSessionId: sessionIdRef.current,
        puzzleSnapshot,
          });
        }
      } else {
        // isOneAway / isAlmostRainbow are computed once at submission time
        // above, so the local attempt and the durable guess event can never
        // disagree about the same guess.
        const attempt: GuessAttempt = {
          words: [...state.selectedWords],
          groupIndices: guessGroupIndices,
          isCorrect: false,
          isOneAway: isOneAway && !isAlmostRainbow,
          isAlmostRainbow,
          isRainbowAttempt: format.hasRainbow && new Set(guessGroupIndices).size === format.categoryCount,
          guessedAt,
        };

        // Miss: now that the suspense is over, the grid "reject" shake and the
        // mistake update happen together (the outcome wasn't revealed before).
        vibrateError();
        setShaking(true);
        // Owned by this mounted board like the loss reveal: cleared on unmount,
        // so a late timer never updates a board that is gone.
        lossRevealTimers.current.push(setTimeout(() => setShaking(false), WRONG_SHAKE_MS));

        if (isAlmostRainbow) setAlmostRainbow(true);
        else if (isOneAway) setOneAway(true);

        const newMistakes = state.mistakes + 1;
        const isLost = newMistakes >= MAX_MISTAKES;

        setState((s) => ({
          ...s,
          mistakes: newMistakes,
          isComplete: isLost,
          isWon: false,
          guessHistory: [...s.guessHistory, attempt],
        }));

        if (isLost) {
          const fullGuessHistory = [...state.guessHistory, attempt];
          const shareGrid = buildShareGrid(fullGuessHistory, puzzle);

          const lossSnapshot = eventSnapshot({ mistakes: newMistakes });

          const lossStatsParams = {
            puzzleId: puzzle.id,
            won: false,
            mistakes: newMistakes,
            activeTimeSeconds: activeSecondsRef.current,
            foundRainbow: state.gotRainbow,
            rainbowSolveIndex: state.rainbowSolveIndex,
            solveOrder: getSolveOrder(state.solvedGroups),
            hintsUsed: effectiveSmallHintUsed || effectiveFullHintUsed,
            shareGrid,
            guessHistory: toGuessEventInputs(fullGuessHistory, lossSnapshot),
          };

          void commitOfficialResult(false, newMistakes, lossStatsParams);

          const sortedIndices = puzzle.groups
            .map((g, i) => ({ idx: i, diff: g.difficulty }))
            .sort((a, b) => a.diff - b.diff)
            .map((item) => item.idx);

          const unsolvedIndices = sortedIndices.filter((idx) => !state.solvedGroups.includes(idx));
          unsolvedIndices.forEach((groupIdx, i) => {
            lossRevealTimers.current.push(setTimeout(() => {
              const solvedWords = puzzle.groups[groupIdx].words;
              setLastRevealedGroup(groupIdx);
              setShuffledWords((prev) => prev.filter((w) => !solvedWords.includes(w)));
              setState((s) => ({ ...s, solvedGroups: [...s.solvedGroups, groupIdx] }));
            }, 800 + i * 1500));
          });
        }
      }
    }, totalDelay);
  }, [state, puzzle, format, rainbowHerring, rainbowWords, getWordGroupIndex, tileColors, smallHintUsed, fullHintUsed, recordGuess, submittedGuessCount, toGuessEventInputs, eventSnapshot, commitOfficialResult, effectiveSmallHintUsed, effectiveFullHintUsed, getSolveOrder]);

  const remainingWords = useMemo(() => {
    const solvedWords = state.solvedGroups
      .filter((i) => i !== revealHoldGroupIdx)
      .flatMap((i) => puzzle.groups[i].words);
    return shuffledWords.filter((w) => !solvedWords.includes(w));
  }, [shuffledWords, state.solvedGroups, revealHoldGroupIdx, puzzle]);

  return {
    /**
     * The board shape this game is running: grid size, category count,
     * answers per category, colour order, mistake allowance and whether a
     * Rainbow exists. Exposed so the board renders from the same single
     * source the rules are enforced from, rather than re-deriving it.
     */
    format,
    /** This puzzle's Rainbow answers, or null. See rainbowHerringFor. */
    rainbowHerring,
    /**
     * The localStorage progress key this attempt reads and writes. Exposed so
     * anything that needs THIS attempt's stored blob (the board's played-
     * difficulty lookup, for one) reads the same namespaced key the hook
     * does, rather than re-deriving a bare puzzle id that would miss a Mini,
     * Beta or custom game entirely.
     */
    storageId,
    state,
    remainingWords,
    toggleWord,
    deselectAll,
    shuffle,
    submitGuess,
    shaking,
    checkingWords,
    lastRevealedGroup,
    releaseRevealHold,
    setWordOrder,
    fireWinCelebration,
    oneAway,
    setOneAway,
    almostRainbow,
    setAlmostRainbow,
    rainbowWords,
    showRainbowPopup,
    matchedWords,
    tileColors,
    setTileColor,
    clearAllColors,
    hasAnyColor,
    /**
     * The same restore-aware hint flags every recording path above already
     * uses — exposed so the BOARD renders off them too. The page-level
     * smallHintUsed/fullHintUsed props reset to false on every remount, so a
     * board gated on the raw props drops the revealed hint content after a
     * refresh while the session still (correctly) counts the hint as spent.
     */
    effectiveSmallHintUsed,
    effectiveFullHintUsed,
    // What the board SHOWS: recorded reveals, plus hints opened view-only after
    // the puzzle was resolved (never persisted, never counted).
    smallHintVisible: effectiveSmallHintUsed || (hintsViewOnly && smallHintUsed),
    fullHintVisible: effectiveFullHintUsed || (hintsViewOnly && fullHintUsed),
    hintsViewOnly,
    markRainbowFound,
    handleDragStart,
    handleDragOver,
    handleDrop,
    handleTouchDragMove,
    handleTouchDragEnd,
    alreadyGuessed,
    isOfficialAttemptRef,
    /**
     * isOfficialAttemptRef as render state: null until a completion in THIS
     * mount has been saved (or refused), then whether it became the official
     * result. A game restored already finished never sets it. The results
     * popup waits on it before reading stats, and only a live, official,
     * Daily win counts as a newly earned streak day.
     */
    officialAttempt,
    /**
     * The finished game read back from the server, when this board is one
     * (see lib/finishedGame.ts), else null. Its `detail` says whether the
     * guess-by-guess history is known or only the outcome.
     */
    restored,
    /**
     * The durable session this attempt belongs to. Exposed so GameBoard's
     * post-completion "Spot the Rainbow" bonus can attach its own writes to
     * the CORRECT session by id, instead of re-deriving one from
     * puzzle + identity — a lookup that can now match the wrong row, since a
     * puzzle+identity may legitimately have both a completed official session
     * and a later in-progress replay.
     */
    sessionIdRef,
    /**
     * The single resume-safe active-play timer for this attempt. Exposed so
     * the post-completion Rainbow bonus can stamp its guess event with the
     * same active-time basis as every other event.
     *
     * Reading it after completion yields the FINAL solve time: the timer
     * freezes the moment isComplete flips, so time spent in the bonus round
     * is deliberately never added to it.
     */
    activeSecondsRef,
    /**
     * The same active-play total as RENDER state, updated about once a
     * second while the board is visible and unfinished, and frozen at the
     * final solve time afterwards.
     *
     * Exposed for formats that display a clock (format.showsTimer — Mini
     * today). A format that doesn't simply never reads it; nothing about the
     * measuring or recording differs between the two.
     */
    activeSeconds,
    /**
     * The guess number the next durable guess event should use, shared with
     * the bonus Rainbow path so it participates in the same
     * (game_session_id, guess_number) idempotency key as every other guess.
     *
     * A successful bonus attempt is appended to guessHistory, so the count
     * advances on its own. A FAILED one is not (it has no share-grid row), so
     * failedBonusAttempts is added separately — without it, a player who
     * failed the bonus, refreshed and failed again would have the second
     * attempt silently discarded as a duplicate.
     */
    nextGuessNumber: (failedBonusAttempts = 0) =>
      // Never below a guess the server already holds for a restored game,
      // whose history here may be only the outcome.
      Math.max(submittedGuessCount(state.guessHistory), restored?.lastGuessNumber ?? 0) + failedBonusAttempts + 1,
  };
}
