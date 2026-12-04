import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { MegaIdentity } from "@/components/mega/MegaIdentity";
import { MegaAvatar } from "@/components/mega/MegaAvatar";
import { MegaProposalCard } from "@/components/mega/MegaProposalCard";
import { sendCancelProposal } from "@/lib/mega/roomClient";
import type { MegaGuestIdentity } from "@/components/mega/megaIdentityModel";
import { useMegaRoomPaint } from "@/lib/mega/useMegaRoomPaint";
import { Archive, DoorOpen, Eraser, MousePointer2 } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import "@/components/mega/mega.css";
import "./mega-archive.css";
import { useMegaTvMode } from "@/components/mega/useMegaTvMode";
import { loadSettings, saveSettings } from "@/lib/settings";
import { MegaSettings } from "@/components/mega/MegaSettings";
import { useGamePageTheme } from "@/hooks/useGamePageTheme";
import { megaArchiveOn, megaRoomCodesOn } from "@/lib/mega/megaFlag";
import { MEGA_COLORS, MEGA_GROUP_COUNT } from "@/lib/mega/megaConfig";
import { alpha, keyOf, moveWord } from "@/lib/mega/megaRules";
import { MegaHintTray } from "@/components/mega/MegaHintTray";
import { createRoom, getRoomCode, inviteLink, joinRoom, pollRoom, sendGuess, sendProposal, sendVote, saveRoomAppearance, sendHint, sendMove, sendShuffle, setSoloRoomId, soloRoomId, previewLinkPending, previewLinkHandled, type MegaGroup, type RoomError, type RoomSnapshot } from "@/lib/mega/roomClient";

/**
 * /mega — Mega Categories, the 8×8 sibling of Rainbow (3×3 Mini, 4×4 Rainbow).
 *  - The board, its answers and the Rainbow live only on the server
 *    (supabase/migrations/0016_mega_rooms.sql). The page gets words, the 16
 *    Rainbow-striped words (marked from the first screen) and the groups
 *    already solved or revealed. Every guess is judged on the server; solo is a
 *    one-player room, so a solo game also survives a reload or another device.
 *  - /mega/room/:roomId plays one board together (co-op): one shared board
 *    order, solved groups (with who found each), the 8 shared mistakes and the
 *    hints are the room's; each player's tile selection stays in their browser.
 *  - Tiles can be dragged (mouse, touch) or moved with Shift + arrow keys, as
 *    Rainbow's Arrange Tiles does; a move is sent once, on drop, and Shuffle is
 *    shared. Rainbow-striped words keep their stripes wherever players move them.
 *    Rearranging never costs a mistake.
 *  - Solved groups leave the grid for the top, two per row, in solve order.
 *  - Hints follow Rainbow (Small: extra words; Large: pictures),
 *    once each per game and shared with the room.
 * Room and solo saves only use "rc-mega:" keys. The Rainbow Animation
 * preference is shared with Rainbow on this browser; other data stays untouched.
 */

type Board = RoomSnapshot;
const playerLabel = (roster: Board["players"], id: string) => roster.find((p) => p.name === id)?.appearance?.name ?? id;
/** A move in progress (dragging) or sent and not yet confirmed: "put word before `before`". */
type Intent = { word: string; before: string | null };
type Drag = { word: string; x: number; y: number; grabX: number; grabY: number };
type Status = "joining" | "ok" | RoomError;
type Fit = { px: number; parts?: [string, string] };
type PaintMode = "select" | "eraser" | number;
type TilePaint = Record<string, number>;
const paintKey = (id: string) => `rc-mega:room:${id}:paint`;
function loadPaint(id: string): TilePaint {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(paintKey(id)) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw).filter(([, color]) =>
          Number.isInteger(color) && color >= 1 && color < MEGA_COLORS.length))
      : {};
  } catch { return {}; }
}

type Measure = { W: number; H: number; face: string; track: number };

/* Arrange Tiles, as in Rainbow (WordTile/GameBoard, #78/#80): a press becomes a
   drag only past DRAG_THRESHOLD_PX (shorter is a tap), and the click a short
   drag can still fire is ignored for a moment on WHICHEVER tile it lands, so a
   drag never selects the tile that slid into its place. A new press clears it. */
const DRAG_THRESHOLD_PX = 8;
const IGNORE_CLICKS_AFTER_DRAG_MS = 600;
const DRAG_SETTLE_MS = 200;
let ignoreClicksUntil = 0;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = (ms: number) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));

/* Tile text fitting (mirrors Rainbow: shrink to fit, else split over two lines). */
let measureCtx: CanvasRenderingContext2D | null = null;
function textW(s: string, px: number, m: Measure) {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return s.length * px * 0.62;
  measureCtx.font = `700 ${px}px ${m.face}`;
  return measureCtx.measureText(s).width + s.length * px * m.track;
}
/* TV mode lets the text grow with the bigger tiles (normal play keeps Rainbow's 18 px cap). */
const TILE_PX = { max: 18, share: 0.2 };
const TV_TILE_PX = { max: 56, share: 0.24 };
function fitWord(w: string, m: Measure, size = TILE_PX): Fit {
  const base = Math.max(11, Math.min(size.max, m.W * size.share));
  const aw = m.W - 6, ah = m.H - 8;
  const one = Math.min(base, (base * aw) / textW(w, base, m));
  if (one >= 9.5 || w.length < 7 || /[\s-]/.test(w)) return { px: one };
  const cut = Math.ceil(w.length / 2);
  const parts: [string, string] = [w.slice(0, cut), w.slice(cut)];
  const two = Math.min(base, (base * aw) / Math.max(textW(parts[0] + "-", base, m), textW(parts[1], base, m)), ah / 2.2);
  return two > one * 1.1 ? { px: two, parts } : { px: one };
}

const MegaHeader = ({ children }: { children?: ReactNode }) => (
  <header className="top"><div className="top-in">
    <h1 className="mark" aria-label="Mega Categories"><span className="l1" aria-hidden="true"><span>M</span><span>e</span><span>g</span><span>a</span></span><span className="l2" aria-hidden="true">Categories</span></h1>
    <div className="top-btns">{children}</div>
  </div></header>
);
/* Full screen (TV) mode puts the controls in a rail beside the board; normal play renders them unwrapped. */
function TvRail({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <div className="tv-rail">{children}</div> : <>{children}</>;
}
function MegaMessage({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <div className="mega-root"><MegaHeader />
      <main className="wrap"><div className="ended"><h2>{title}</h2>{action && <button className="pill solid" onClick={onAction}>{action}</button>}</div></main>
    </div>
  );
}

/** Each room gets a fresh game instance; /mega is this browser's solo game (a one-player room). */
export default function MegaPage() {
  const { roomId, archiveSlug } = useParams();
  if (roomId) return <Mega key={roomId} roomId={roomId} solo={false} />;
  if (archiveSlug && !/^[a-z0-9-]{3,40}$/.test(archiveSlug)) return <MegaMessage title="Puzzle unavailable" />;
  return <SoloMega key={archiveSlug ?? "current"} archiveSlug={archiveSlug} />;
}

function SoloMega({ archiveSlug }: { archiveSlug?: string }) {
  useGamePageTheme();
  // A fresh preview link starts a new game on the preview board.
  const [id, setId] = useState<string | null>(() => (!archiveSlug && previewLinkPending() ? null : soloRoomId(archiveSlug)));
  const [failed, setFailed] = useState<RoomError | null>(null);
  const starting = useRef(false);
  const fresh = useCallback(async () => {
    if (starting.current) return;
    starting.current = true;
    setFailed(null);
    const r = await createRoom("solo", archiveSlug);
    starting.current = false;
    if ("error" in r) { setFailed(r.error); return; }
    setSoloRoomId(r.snapshot.room_id, archiveSlug);
    if (!archiveSlug) previewLinkHandled();
    setId(r.snapshot.room_id);
  }, [archiveSlug]);
  useEffect(() => { if (!id) void fresh(); }, [id, fresh]);
  if (failed === "unavailable") return <MegaMessage title="Mega isn't available right now" />;
  if (failed) return <MegaMessage title="Couldn't start a game" action="Try again" onAction={() => void fresh()} />;
  if (!id) return <MegaMessage title="Starting a game…" />;
  return <Mega key={id} roomId={id} solo archiveSlug={archiveSlug} onNewSolo={() => { setId(null); }} />;
}

function Mega({ roomId, solo, archiveSlug, onNewSolo }: { roomId: string; solo: boolean; archiveSlug?: string; onNewSolo?: () => void }) {
  useGamePageTheme();
  const navigate = useNavigate();
  const inRoom = !solo;
  const [rainbowAnimated, setRainbowAnimated] = useState(() => loadSettings().showRainbowColors);
  function changeRainbowAnimation(showRainbowColors: boolean) {
    setRainbowAnimated(showRainbowColors);
    // Re-read settings so another tab's latest unrelated changes aren't lost.
    try { saveSettings({ ...loadSettings(), showRainbowColors }); }
    catch { /* The preference still takes effect for this visit. */ }
  }
  const tv = useMegaTvMode();

  const [board, setBoard] = useState<Board | null>(null);
  const boardRef = useRef(board);
  const commit = useCallback((b: Board) => { boardRef.current = b; setBoard(b); }, []);

  const [selected, setSelected] = useState<string[]>([]);
  const [paintMode, setPaintMode] = useState<PaintMode>("select");
  const [soloPaint, setSoloPaint] = useState<TilePaint>(() => solo ? loadPaint(roomId) : {});
  useEffect(() => {
    if (!solo) return;
    try { localStorage.setItem(paintKey(roomId), JSON.stringify(soloPaint)); }
    catch { /* colors still work for this visit */ }
  }, [roomId, solo, soloPaint]);
  // The local preview of a drag, then the sent move until the room confirms it.
  const [intent, setIntent] = useState<Intent | null>(null);
  const intentRef = useRef<Intent | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const endPressRef = useRef<(() => void) | null>(null);
  const [players, setPlayers] = useState<RoomSnapshot["players"]>([]);
  const [status, setStatus] = useState<Status>("joining");
  // A room that ends or becomes unavailable shows a message page: leave TV mode (and full screen) first.
  const tvExit = tv.exit;
  useEffect(() => { if (status === "missing" || status === "full" || status === "forbidden" || status === "unavailable") tvExit(); }, [status, tvExit]);
  const [copied, setCopied] = useState(false);
  const [roomCode, setRoomCode] = useState<{ roomId: string; code: string; expiresAt: number } | null>(null);
  const [showLink, setShowLink] = useState(false);
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<{ msg: string; id: number } | null>(null);
  const [live, setLive] = useState("");
  const [help, setHelp] = useState(false);
  const [hintSheet, setHintSheet] = useState(false);
  const [navWord, setNavWord] = useState<string | null>(null);
  const [voting, setVoting] = useState(false);
  const [cancelIssue, setCancelIssue] = useState<{ id: string; message: string } | null>(null);
  const [cancellingProposal, setCancellingProposal] = useState<string | null>(null);
  const cancelInFlight = useRef<string | null>(null);
  const [proposalDeadline, setProposalDeadline] = useState(0);
  const [proposalElapsed, setProposalElapsed] = useState(false);
  const queued = useRef<{ snap: RoomSnapshot; fromMe: boolean } | null>(null);
  const applying = useRef(false);
  const mount = useRef(true);
  useEffect(() => { mount.current = true; return () => { mount.current = false; }; }, []);
  const [measure, setMeasure] = useState<Measure | null>(null);

  // The board as drawn: the shared (or solo) order, plus this player's own drag
  // preview or not-yet-confirmed drop. Solved words are never drawn, so a late
  // or refused move can't bring one back.
  const marked = useMemo(() => new Set(board?.marked ?? []), [board]);
  const doneWords = useMemo(() => new Set([...(board?.solved ?? []), ...(board?.revealed ?? [])].flatMap((g) => g.words)), [board]);
  const liveSet = useMemo(() => new Set((board?.order ?? []).filter((w) => !doneWords.has(w))), [board, doneWords]);
  const order = useMemo(() => {
    const base = board?.order ?? [];
    return intent ? moveWord(base, liveSet, intent.word, intent.before) ?? base : base;
  }, [board, liveSet, intent]);
  const orderRef = useRef(order);
  orderRef.current = order;
  const liveWords = order.filter((w) => !doneWords.has(w));
  const pendingMove = useRef(false);

  const busy = useRef(false);
  const gen = useRef(0);
  const meName = useRef<string | null>(null);
  const focusInGrid = useRef(false);
  const lastFocus = useRef<HTMLElement | null>(null);
  const pendingFlip = useRef<{ rects: Map<string, DOMRect>; arrive?: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((msg: string, ms = 1800) => {
    const id = Date.now() + Math.random();
    setToast({ msg, id });
    setLive(msg);
    window.setTimeout(() => setToast((t) => (t && t.id === id ? null : t)), ms);
  }, []);

  /* ---------- motion ---------- */
  const tileEls = (words: string[]) => words.map((w) => gridRef.current?.querySelector<HTMLElement>(`[data-tile][data-word="${CSS.escape(w)}"]`)).filter(Boolean) as HTMLElement[];
  const capture = useCallback((arrive?: number) => {
    const rects = new Map<string, DOMRect>();
    gridRef.current?.querySelectorAll<HTMLElement>("[data-tile]").forEach((el) => rects.set(el.dataset.word!, el.getBoundingClientRect()));
    pendingFlip.current = { rects, arrive };
  }, []);
  const bounce = useCallback(async (words: string[]) => {
    if (reduced()) return;
    const visible = tileEls(words);
    if (!visible.length) return;
    visible.forEach((el, i) => el.animate([{ transform: "translateY(0)" }, { transform: "translateY(-11px)", offset: 0.45 }, { transform: "translateY(0)" }], { duration: 400, delay: i * 70, easing: "ease-in-out" }));
    await wait(400 + 70 * (visible.length - 1));
  }, []); // tileEls uses only the stable grid ref
  async function shake(words: string[]) {
    if (reduced()) return;
    tileEls(words).forEach((el) => el.animate([{ transform: "translateX(0)" }, { transform: "translateX(-6px)" }, { transform: "translateX(6px)" }, { transform: "translateX(-4px)" }, { transform: "translateX(4px)" }, { transform: "translateX(0)" }], { duration: 400, easing: "ease-out" }));
    await wait(420);
  }

  useLayoutEffect(() => {
    const p = pendingFlip.current;
    pendingFlip.current = null;
    if (p && !reduced()) {
      gridRef.current?.querySelectorAll<HTMLElement>("[data-tile]").forEach((el) => {
        if (el.dataset.word === dragRef.current?.word) return; // the lifted tile follows the pointer instead
        const a = p.rects.get(el.dataset.word!);
        if (!a) return;
        const b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
        if (dx || dy) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
      });
      const bar = p.arrive != null ? stageRef.current?.querySelector(`[data-bar="${p.arrive}"]`) : null;
      bar?.animate([{ transform: "scale(.92)", opacity: 0 }, { transform: "scale(1.06)", opacity: 1, offset: 0.45 }, { transform: "scale(1)" }], { duration: 620, easing: "ease-in-out" });
    }
    // A solved tile that had focus leaves the board: keep keyboard players on the board.
    if (focusInGrid.current && (!document.activeElement || document.activeElement === document.body)) {
      gridRef.current?.querySelector<HTMLElement>('[data-nav][tabindex="0"]')?.focus({ preventScroll: true });
    }
    // A reorder moved the lifted tile's slot: keep it under the pointer.
    if (dragRef.current) placeLifted();
  }, [board, order]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- tile text fitting ---------- */
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const read = () => {
      const t = grid.querySelector<HTMLElement>(".tile"), w = t?.querySelector<HTMLElement>(".w");
      if (!t || !w) return;
      const cs = getComputedStyle(w);
      const next = { W: Math.round(t.clientWidth * 2) / 2, H: Math.round(t.clientHeight * 2) / 2, face: cs.fontFamily, track: (parseFloat(cs.letterSpacing) || 0) / (parseFloat(cs.fontSize) || 16) };
      setMeasure((m) => (m && m.W === next.W && m.H === next.H && m.face === next.face && Math.abs(m.track - next.track) < 1e-3 ? m : next));
    };
    const ro = new ResizeObserver(() => requestAnimationFrame(read));
    ro.observe(grid);
    read();
    document.fonts?.ready.then(() => { measureCtx = null; setMeasure(null); requestAnimationFrame(read); });
    return () => ro.disconnect();
  }, [board === null, status]);
  const allWords = board?.order;
  const fits = useMemo(() => (measure && allWords ? Object.fromEntries(allWords.map((w) => [w, fitWord(w, measure, tv.on ? TV_TILE_PX : TILE_PX)])) as Record<string, Fit> : {}), [measure, allWords, tv.on]);

  /* ---------- toast placement (incl. the short-phone fix: never off-screen) ---------- */
  useLayoutEffect(() => {
    const el = toastRef.current, stage = stageRef.current;
    if (!toast || !el || !stage) return;
    // Over the top of the grid, below the room strip and the solved groups (which now sit above the grid).
    el.style.top = (gridRef.current ? gridRef.current.offsetTop + 10 : slotRef.current?.offsetHeight ? slotRef.current.offsetHeight + 10 : 6) + "px";
    const tr = el.getBoundingClientRect();
    if (tr.top < 0 || tr.bottom > window.innerHeight) {
      const ctop = controlsRef.current?.getBoundingClientRect().top ?? window.innerHeight;
      const y = Math.max(8, Math.min(window.innerHeight - tr.height - 8, ctop - tr.height - 12));
      el.style.top = y - stage.getBoundingClientRect().top + "px";
    }
  }, [toast]);

  /* ---------- shared room ---------- */
  const commitSnapshot = useCallback((snap: RoomSnapshot, fromMe = false) => {
    const cur = boardRef.current;
    if (cur && snap.version <= cur.version) return;
    setPlayers(snap.players);
    meName.current = snap.players.find((p) => p.you)?.name ?? meName.current;
    if (snap.proposal?.status === "pending") {
      setProposalDeadline(Date.now() + snap.proposal.remaining_ms);
      setProposalElapsed(snap.proposal.remaining_ms <= 0);
    } else {
      setProposalDeadline(0);
      setProposalElapsed(false);
    }
    if (cur && inRoom && cur.proposal?.id === snap.proposal?.id
      && cur.proposal?.status === "pending" && snap.proposal?.status === "rejected") showToast("Proposal rejected");
    const acceptedMiss = inRoom && snap.proposal?.status === "accepted"
      && (snap.proposal.result === "one-away" || snap.proposal.result === "incorrect")
      && (cur?.proposal?.id !== snap.proposal.id || cur?.proposal?.status !== "accepted");
    if (cur && acceptedMiss) showToast(snap.proposal?.result === "one-away" ? "One Away..." : "Incorrect");
    if (cur && !fromMe && !acceptedMiss) {
      const theirSolve = snap.solved.slice(cur.solved.length).filter((s) => s.by !== meName.current).pop();
      const theirMiss = snap.guesses.slice(cur.guesses.length).filter((g) => !g.ok && g.by !== meName.current).pop();
      const theirHint = snap.hints.used.slice(cur.hints.used.length).filter((h) => h.by !== meName.current).pop();
      if (theirSolve) showToast(`${playerLabel(snap.players, theirSolve.by)} found ${theirSolve.name}`);
      else if (theirMiss) showToast(`${playerLabel(snap.players, theirMiss.by)} made a mistake`);
      else if (theirHint) showToast(`${playerLabel(snap.players, theirHint.by)} used a ${theirHint.kind === "small" ? "Small" : theirHint.kind === "large" ? "Large" : "Full"} Hint`);
      else if (snap.shuffles > cur.shuffles && snap.shuffled_by && snap.shuffled_by !== meName.current) showToast(`${playerLabel(snap.players, snap.shuffled_by)} shuffled the board`);
    }
    const newGroups = snap.solved.slice(cur?.solved.length ?? 0);
    if (cur) capture(newGroups.length ? newGroups[newGroups.length - 1].group : undefined);
    const gone = new Set([...snap.solved, ...snap.revealed].flatMap((g) => g.words));
    setSelected((sel) => (snap.over ? [] : sel.filter((w) => !gone.has(w))));
    commit(snap);
    const last = newGroups[newGroups.length - 1];
    if (last) setLive(`${last.by === meName.current ? "You" : playerLabel(snap.players, last.by)} solved ${last.name}: ${alpha(last.words).join(", ")}.`);
  }, [capture, commit, inRoom, showToast]);

  // Serialize snapshots while a new, accepted correct guess bounces. This
  // catches the proposer/approver response and polling spectators in the same
  // place. Room version and committed guess history de-duplicate retries.
  const applySnapshot = useCallback((snap: RoomSnapshot, fromMe = false) => {
    if (!snap.voting_enabled || !boardRef.current) { commitSnapshot(snap, fromMe); return; }
    if (snap.version <= boardRef.current.version || (queued.current && snap.version <= queued.current.snap.version)) return;
    queued.current = { snap, fromMe };
    if (applying.current) return;
    applying.current = true;
    void (async () => {
      try {
        while (mount.current && queued.current) {
          const next = queued.current;
          queued.current = null;
          const cur = boardRef.current;
          if (!cur || next.snap.version <= cur.version) continue;
          for (const g of next.snap.guesses.slice(cur.guesses.length)) if (g.ok) {
            await bounce(g.w);
            if (!mount.current) return;
          }
          commitSnapshot(next.snap, next.fromMe);
        }
      } finally { applying.current = false; }
    })();
  }, [commitSnapshot, bounce]);

  useEffect(() => {
    if (!proposalDeadline || proposalElapsed) return;
    const timeout = window.setTimeout(() => { setProposalElapsed(true); showToast("Proposal expired"); }, Math.max(0, proposalDeadline - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [proposalDeadline, proposalElapsed, showToast]);

  useEffect(() => {
    let alive = true;
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    (async () => {
      // Join, retrying a dropped request with a growing pause.
      let fails = 0;
      for (;;) {
        const j = await joinRoom(roomId);
        if (!alive) return;
        if (!("error" in j)) { setStatus("ok"); applySnapshot(j.snapshot, true); break; }
        if (solo && (j.error === "missing" || j.error === "forbidden")) { onNewSolo?.(); return; } // that solo game is gone: start a new one
        if (j.error !== "offline") { setStatus(j.error === "invalid" ? "missing" : j.error); return; }
        fails += 1;
        setStatus("offline");
        await sleep(Math.min(8000, 1000 * fails));
        if (!alive) return;
      }
      // Then follow the room: a cheap check every ~1.2 s while visible (less when hidden).
      fails = 0;
      while (alive) {
        await sleep(fails ? Math.min(8000, 1000 * fails) : document.hidden ? 5000 : 1200);
        if (!alive) return;
        const r = await pollRoom(roomId, boardRef.current?.version ?? 0, boardRef.current?.voting_enabled ? !document.hidden : undefined);
        if (!alive) return;
        if ("error" in r) {
          if (r.error === "missing" || r.error === "forbidden") { setStatus(r.error); return; }
          fails += 1;
          setStatus("offline");
          continue;
        }
        fails = 0;
        setStatus("ok");
        if ("snapshot" in r) applySnapshot(r.snapshot);
      }
    })();
    return () => { alive = false; };
  }, [roomId, solo, onNewSolo, applySnapshot, inRoom]);

  const roomPaint = useMegaRoomPaint(roomId, inRoom ? board : null, applySnapshot, showToast);
  const paint = inRoom ? roomPaint.colors : soloPaint;

  /* ---------- actions ---------- */
  function toggle(w: string) {
    // The click a short drag can fire lands on whichever tile slid under the finger: ignore it.
    if (performance.now() < ignoreClicksUntil) { ignoreClicksUntil = 0; return; }
    if (busy.current || !board || board.over) return;
    setNavWord(w);
    if (paintMode !== "select") {
      if (inRoom) {
        roomPaint.paint(w, paintMode);
        return;
      }
      setSoloPaint((colors) => {
        if (paintMode === "eraser" || colors[w] === paintMode) {
          if (!Object.prototype.hasOwnProperty.call(colors, w)) return colors;
          const { [w]: _removed, ...next } = colors;
          return next;
        }
        return { ...colors, [w]: paintMode };
      });
      return;
    }
    setSelected((sel) => (sel.includes(w) ? sel.filter((x) => x !== w) : sel.length < 4 ? [...sel, w] : sel));
  }

  /* ---------- arranging tiles (Rainbow's Arrange Tiles: lift, gap, settle) ---------- */
  const tileEl = (w: string) => gridRef.current?.querySelector<HTMLElement>(`[data-tile][data-word="${CSS.escape(w)}"]`) ?? null;
  const setMove = (i: Intent | null) => { intentRef.current = i; setIntent(i); };
  const movable = (o: readonly string[]) => o.filter((w) => !doneWords.has(w));

  /** Keeps the lifted tile under the pointer, measured from its current slot's layout box. */
  function placeLifted() {
    const d = dragRef.current, el = d && tileEl(d.word), parent = el?.offsetParent as HTMLElement | null | undefined;
    if (!d || !el || !parent) return;
    const p = parent.getBoundingClientRect();
    el.style.transform = `translate(${d.x - d.grabX - (p.left + parent.clientLeft + el.offsetLeft)}px, ${d.y - d.grabY - (p.top + parent.clientTop + el.offsetTop)}px) scale(1.06)`;
  }
  function settle(w: string) {
    setLifted(null);
    const el = tileEl(w);
    if (!el) return;
    el.style.transition = reduced() ? "" : `transform ${DRAG_SETTLE_MS}ms cubic-bezier(.2,.8,.2,1)`;
    el.style.transform = "";
    window.setTimeout(() => { el.style.transition = ""; el.style.zIndex = ""; }, DRAG_SETTLE_MS + 40);
  }
  /** Drops a drag without sending anything (Escape, focus lost, or the board changed under it). */
  function cancelDrag() {
    const d = dragRef.current;
    endPressRef.current?.();
    if (!d) return;
    dragRef.current = null;
    capture();
    setMove(null);
    settle(d.word);
  }
  /** Sends one move; it shows until the room answers. */
  async function commitMove(i: Intent) {
    if (!boardRef.current) return;
    pendingMove.current = true;
    const r = await sendMove(roomId, i.word, i.before);
    pendingMove.current = false;
    if (intentRef.current === i) {
      capture();
      if (!("error" in r)) applySnapshot(r.snapshot, true);
      setMove(null);
    }
    if ("error" in r) {
      if (r.error === "missing") setStatus("missing");
      else showToast("Couldn't reach the room. Try again.");
    }
  }
  const dragActs = useRef({
    start: (_w: string, _x: number, _y: number, _el: HTMLElement) => {},
    move: (_x: number, _y: number) => {},
    end: () => {},
    cancel: () => {},
  });
  dragActs.current = {
    start(w, x, y, el) {
      const r = el.getBoundingClientRect();
      dragRef.current = { word: w, x, y, grabX: x - r.left, grabY: y - r.top };
      el.style.transition = "none";
      el.style.zIndex = "30";
      const m = movable(orderRef.current);
      setMove({ word: w, before: m[m.indexOf(w) + 1] ?? null });
      setLifted(w);
      placeLifted();
    },
    move(x, y) {
      const d = dragRef.current;
      if (!d) return;
      d.x = x; d.y = y;
      const el = tileEl(d.word), parent = el?.offsetParent as HTMLElement | null | undefined;
      if (parent) {
        const p = parent.getBoundingClientRect(), px = x - p.left - parent.clientLeft, py = y - p.top - parent.clientTop;
        let target: string | null = null;
        gridRef.current?.querySelectorAll<HTMLElement>("[data-tile]").forEach((t) => {
          if (px >= t.offsetLeft && px < t.offsetLeft + t.offsetWidth && py >= t.offsetTop && py < t.offsetTop + t.offsetHeight) target = t.dataset.word ?? null;
        });
        if (target && target !== d.word) {
          const m = movable(orderRef.current), iw = m.indexOf(d.word), it = m.indexOf(target);
          if (iw >= 0 && it >= 0) {
            const before = it > iw ? m[it + 1] ?? null : target;
            if (intentRef.current?.before !== before) { capture(); setMove({ word: d.word, before }); }
          }
        }
      }
      placeLifted();
    },
    end() {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      settle(d.word);
      const i = intentRef.current, b = boardRef.current;
      if (i && b && moveWord(b.order, liveSet, i.word, i.before)) void commitMove(i);
      else setMove(null);
    },
    cancel: cancelDrag,
  };

  /** Pointer press on a tile: mouse and touch take the same path, as in Rainbow's WordTile. */
  function onTilePointerDown(e: React.PointerEvent<HTMLButtonElement>, w: string) {
    ignoreClicksUntil = 0;
    const b = boardRef.current;
    if (!b || b.over || busy.current || pendingMove.current || !e.isPrimary || e.button !== 0) return;
    endPressRef.current?.();
    const pointerId = e.pointerId, startX = e.clientX, startY = e.clientY, el = e.currentTarget;
    let dragging = false;
    const endPress = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
      endPressRef.current = null;
      if (dragging) ignoreClicksUntil = performance.now() + IGNORE_CLICKS_AFTER_DRAG_MS;
    };
    const cancel = () => { const was = dragging; endPress(); if (was) dragActs.current.cancel(); };
    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX && Math.abs(ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        ignoreClicksUntil = Infinity;
        dragActs.current.start(w, ev.clientX, ev.clientY, el);
      }
      ev.preventDefault();
      dragActs.current.move(ev.clientX, ev.clientY);
    }
    function onUp(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return;
      const was = dragging;
      endPress();
      if (was) dragActs.current.end();
    }
    function onCancel(ev: PointerEvent) { if (ev.pointerId === pointerId) cancel(); }
    function onKey(ev: KeyboardEvent) { if (ev.key === "Escape" && dragging) cancel(); }
    function onBlur() { cancel(); }
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    endPressRef.current = endPress;
  }
  useEffect(() => () => endPressRef.current?.(), []);

  // The board changed under a drag (a teammate solved the dragged word's group,
  // or the game ended): let go of it, send nothing, and leave solved words gone.
  useEffect(() => {
    const d = dragRef.current;
    if (d && board && (board.over || doneWords.has(d.word))) cancelDrag();
    if (!d && intentRef.current && board && doneWords.has(intentRef.current.word)) setMove(null);
  }, [board, doneWords]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Shift + Left/Right: move the focused word one place, for everyone (a drop). */
  function keyMove(w: string, dir: -1 | 1) {
    const b = boardRef.current;
    if (!b || b.over || busy.current || pendingMove.current || dragRef.current) return;
    const m = movable(orderRef.current), i = m.indexOf(w);
    const before = dir < 0 ? (i > 0 ? m[i - 1] : undefined) : i >= 0 && i < m.length - 1 ? m[i + 2] ?? null : undefined;
    if (before === undefined) return;
    const next: Intent = { word: w, before };
    capture();
    setMove(next);
    void commitMove(next);
  }

  async function shuffle() {
    const b = boardRef.current;
    if (busy.current || !b || b.over || dragRef.current) return;
    const r = await sendShuffle(roomId);
    if ("error" in r) { if (r.error === "missing") setStatus("missing"); else showToast("Couldn't reach the game. Try again."); return; }
    applySnapshot(r.snapshot, true);
  }

  async function takeHint(kind: "small" | "large") {
    closeHints();
    if (!boardRef.current || boardRef.current.over) return;
    const r = await sendHint(roomId, kind);
    if ("error" in r) { showToast("Couldn't reach the game. Try again."); return; }
    if (r.result === "unavailable") showToast(`No ${kind === "large" ? "Large" : "Small"} Hint for this puzzle`);
    applySnapshot(r.snapshot, true);
  }

  async function saveAppearance(next: MegaGuestIdentity) {
    const r = await saveRoomAppearance(roomId, next);
    if ("snapshot" in r) applySnapshot(r.snapshot, true);
    if ("error" in r) throw new Error(r.error);
  }

  async function vote(approve: boolean) {
    const proposal = boardRef.current?.proposal;
    if (voting || !proposal?.can_vote || proposal.status !== "pending" || proposalElapsed) return;
    setVoting(true);
    try {
      const r = await sendVote(roomId, proposal.id, approve);
      if ("error" in r) { showToast("Couldn't send your vote. Try again."); return; }
      if (r.result === "expired") { setProposalElapsed(true); showToast("Proposal expired"); }
      applySnapshot(r.snapshot, true);
    } finally { setVoting(false); }
  }

  async function cancelProposal() {
    const room = boardRef.current;
    const proposal = room?.proposal;
    if (!proposal || proposal.status !== "pending" || proposalElapsed || cancelInFlight.current
      || !room?.players.some((player) => player.you && player.name === proposal.proposer)) return;
    const id = proposal.id;
    const g0 = gen.current;
    cancelInFlight.current = id;
    setCancellingProposal(id);
    setCancelIssue(null);
    function report(message: string) { setCancelIssue({ id, message }); }
    try {
      const r = await sendCancelProposal(roomId, id);
      if (g0 !== gen.current) return;
      if ("error" in r) { report("Couldn’t cancel. Try again."); return; }
      applySnapshot(r.snapshot, true);
      if (r.result === "cancelled") showToast("Proposal cancelled");
      else if (r.result === "already-decided" || r.result === "stale") report("That proposal has already ended.");
      else report("Only the proposer can cancel.");
    } catch {
      if (g0 === gen.current) report("Couldn’t cancel. Try again.");
    } finally {
      if (cancelInFlight.current === id) cancelInFlight.current = null;
      setCancellingProposal((current) => current === id ? null : current);
    }
  }

  async function submit() {
    const b = boardRef.current;
    if (busy.current || !b || b.over || selected.length !== 4 || (inRoom && b.proposal?.status === "pending" && !proposalElapsed)) return;
    if (dragRef.current) cancelDrag();
    const pick = [...selected];
    if (b.guesses.some((g) => keyOf(g.w) === keyOf(pick))) { showToast("Already guessed!"); return; }
    busy.current = true;
    const g0 = gen.current;
    try {
      if (b.voting_enabled) {
        const answer = await sendProposal(roomId, pick);
        if ("error" in answer) { showToast(answer.error === "invalid" ? "Those tiles are no longer available" : "Couldn't send the proposal. Try again."); return; }
        if (answer.result === "cooldown") showToast("Try again in a moment");
        applySnapshot(answer.snapshot, true);
        return;
      }
      await bounce(pick);
      if (g0 !== gen.current) return;
      const r = await sendGuess(roomId, pick);
      if (g0 !== gen.current) return;
      if ("error" in r) {
        if (r.error === "missing") setStatus("missing");
        else showToast("Couldn't reach the game. Try again.");
        return;
      }
      if (r.result === "one-away" || r.result === "incorrect") { await shake(pick); showToast(r.result === "one-away" ? "One Away..." : "Incorrect"); }
      else if (r.result === "already-solved") showToast("Already solved!");
      else if (r.result === "already-guessed") showToast("Already guessed!");
      if (r.result === "solved") setSelected([]);
      applySnapshot(r.snapshot, true);
    } finally {
      if (g0 === gen.current) busy.current = false;
    }
  }

  function restart() {
    gen.current += 1;
    setHelp(false);
    window.scrollTo({ top: 0 });
    onNewSolo?.();
  }

  async function playWithFriends() {
    if (creating) return;
    setCreating(true);
    const r = await createRoom("room", archiveSlug);
    setCreating(false);
    if ("error" in r) { showToast(r.error === "unavailable" ? "Mega isn't available right now." : "Couldn't start a room. Try again."); return; }
    navigate(`/mega/room/${r.snapshot.room_id}`);
  }

  useEffect(() => {
    if (!megaRoomCodesOn() || !roomId || !inRoom || status !== "ok") return;
    let canceled = false;
    let timer: number | undefined;
    const refresh = async () => {
      const response = await getRoomCode(roomId);
      if (canceled) return;
      if ("code" in response && response.expires_in_ms > 0) {
        setRoomCode({ roomId, code: response.code, expiresAt: Date.now() + response.expires_in_ms });
        timer = window.setTimeout(refresh, response.expires_in_ms + 500);
      } else {
        setRoomCode(null);
      }
    };
    void refresh();
    return () => { canceled = true; window.clearTimeout(timer); };
  }, [inRoom, roomId, status]);
  const visibleRoomCode = megaRoomCodesOn() && roomCode?.roomId === roomId
    && roomCode.expiresAt > Date.now() ? roomCode.code : null;
  const roomCodeLabel = visibleRoomCode
    ? <span className="room-code">Room code: <strong>{visibleRoomCode}</strong></span> : null;

  async function copyInvite() {
    if (!roomId) return;
    const link = inviteLink(roomId);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setShowLink(true);
    }
  }

  /* Results scroll into view once, when the game ends. */
  const wasOver = useRef(board?.over ?? false);
  useEffect(() => {
    if (!board) return;
    if (board.over && !wasOver.current) resultsRef.current?.scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "nearest" });
    wasOver.current = board.over;
  }, [board]);

  /* ---------- keyboard ---------- */
  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (help || hintSheet) {
      if (e.key === "Escape") { e.preventDefault(); if (help) closeHelp(); else closeHints(); return; }
      if (e.key === "Tab" && sheetRef.current) {
        const f = [...sheetRef.current.querySelectorAll<HTMLElement>("button")], first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (!sheetRef.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      }
      return;
    }
    const cur = (e.target as HTMLElement).closest?.<HTMLElement>("[data-nav]");
    if (!cur || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      if (cur.dataset.word) keyMove(cur.dataset.word, e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    e.preventDefault();
    const navs = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])], i = navs.indexOf(cur);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowLeft") next = navs[i - 1];
    else if (e.key === "ArrowRight") next = navs[i + 1];
    else {
      const r = cur.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, down = e.key === "ArrowDown";
      const cand = navs.map((n) => { const b = n.getBoundingClientRect(); return { n, dx: b.left + b.width / 2 - cx, dy: b.top + b.height / 2 - cy }; }).filter((c) => (down ? c.dy > 4 : c.dy < -4));
      if (cand.length) {
        const near = Math.min(...cand.map((c) => Math.abs(c.dy)));
        next = cand.filter((c) => Math.abs(Math.abs(c.dy) - near) < 6).sort((a, b) => Math.abs(a.dx) - Math.abs(b.dx))[0].n;
      }
    }
    if (next) { next.focus(); setNavWord(next.dataset.word ?? null); }
  }
  function openHelp() { lastFocus.current = document.activeElement as HTMLElement; setHelp(true); }
  function closeHelp() { setHelp(false); requestAnimationFrame(() => lastFocus.current?.focus?.()); }
  function openHints() { lastFocus.current = document.activeElement as HTMLElement; setHintSheet(true); }
  function closeHints() { setHintSheet(false); requestAnimationFrame(() => lastFocus.current?.focus?.()); }
  useEffect(() => { if (help || hintSheet) sheetRef.current?.querySelector<HTMLElement>("[data-close]")?.focus(); }, [help, hintSheet]);

  /* ---------- full screen (TV) mode: board-first layout ---------- */
  const mainRef = useRef<HTMLElement>(null);
  const tvBtnRef = useRef<HTMLButtonElement>(null);
  const tvWas = useRef(false);
  useEffect(() => {
    if (tvWas.current === tv.on) return;
    tvWas.current = tv.on;
    setLive(tv.on ? "Full screen on. Press Escape to exit." : "Full screen off.");
    // The button that was pressed is gone (the top bar hides in full screen): keep keyboard focus in the game.
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && rootRef.current?.contains(a)) return;
      if (tv.on) gridRef.current?.querySelector<HTMLElement>('[data-nav][tabindex="0"]')?.focus({ preventScroll: true });
      else tvBtnRef.current?.focus({ preventScroll: true });
    });
  }, [tv.on]);
  // Size the board to the limiting screen dimension (after CrossPuns): as wide as fits beside or above
  // the rail, then as tall as fits; on narrow screens tiles may grow taller, up to square.
  useLayoutEffect(() => {
    const main = mainRef.current, stage = stageRef.current;
    if (!tv.on || !main || !stage) return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      const grid = gridRef.current, rail = main.querySelector<HTMLElement>(".tv-rail");
      const cs = getComputedStyle(main);
      const side = cs.flexDirection === "row";
      const between = parseFloat(side ? cs.columnGap : cs.rowGap) || 0;
      const availW = Math.floor(main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (side && rail ? rail.offsetWidth + between : 0));
      const availH = Math.floor(main.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - (!side && rail ? rail.offsetHeight + between : 0));
      if (availW < 80 || availH < 80) return;
      grid?.style.removeProperty("--th");
      let w = availW, h = 0;
      for (let i = 0; i < 8; i++) {
        stage.style.setProperty("--tv-w", `${w}px`);
        h = stage.offsetHeight;
        if (h <= availH) break;
        w = Math.max(80, Math.floor((w * availH) / h));
      }
      if (grid && w >= availW && availH - h > 4) {
        const rows = Math.ceil(grid.children.length / 8);
        const gs = getComputedStyle(grid), rowGap = parseFloat(gs.rowGap) || 0;
        const tileW = (grid.clientWidth - 7 * (parseFloat(gs.columnGap) || 0)) / 8;
        const curTh = rows ? (grid.clientHeight - (rows - 1) * rowGap) / rows : 0;
        const th = Math.min(tileW, curTh + (availH - h) / Math.max(rows, 1));
        if (rows && th > curTh + 1) grid.style.setProperty("--th", `${Math.floor(th)}px`);
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(fit); };
    fit();
    const ro = new ResizeObserver(schedule);
    ro.observe(main);
    ro.observe(stage);
    const rail = main.querySelector(".tv-rail");
    if (rail) ro.observe(rail);
    const grid = gridRef.current;
    return () => {
      ro.disconnect(); cancelAnimationFrame(frame);
      for (const el of [stage, grid]) { el?.style.removeProperty("--tv-w"); el?.style.removeProperty("--th"); if (el && !el.getAttribute("style")) el.removeAttribute("style"); }
    };
  }, [tv.on, board === null]);

  /* ---------- render ---------- */
  const navTarget = navWord && liveWords.includes(navWord) ? navWord : liveWords[0];
  const me = players.find((p) => p.you)?.name;
  const maxMistakes = board?.max_mistakes ?? 8;
  const left = board ? maxMistakes - board.mistakes : maxMistakes;
  const hintsUsed = board?.hints.used ?? [];
  const usedHint = (k: "small" | "large") => hintsUsed.some((h) => h.kind === k);

  const header = (
    <MegaHeader>
      {megaRoomCodesOn() && !inRoom && <Link className="icon-btn mega-archive-nav" to="/mega/room" aria-label="Join a Room" title="Join a Room"><DoorOpen aria-hidden="true" /></Link>}
      {megaArchiveOn() && <Link className="icon-btn mega-archive-nav" to="/mega/archive" aria-label="Mega Archive" title="Mega Archive"><Archive aria-hidden="true" /></Link>}
      <button className="icon-btn" aria-label="Hints" onClick={openHints} disabled={!board || board.over}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3z" /></svg></button>
      <button className="icon-btn" aria-label="How to play" onClick={openHelp}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9.5" /><path d="M9.4 9.3a2.7 2.7 0 0 1 5.2 1c0 1.8-2.6 2.3-2.6 3.9" /><circle cx="12" cy="17.3" r=".6" fill="currentColor" /></svg></button>
      <MegaSettings rainbowAnimated={rainbowAnimated} onRainbowAnimationChange={changeRainbowAnimation} />
      <button className="icon-btn tv-btn" ref={tvBtnRef} aria-label="Full screen" title="Full screen (TV mode)" onClick={tv.enter}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="13" rx="2" /><path d="M8 21h8M12 17.5V21" /></svg>
      </button>
    </MegaHeader>
  );
  // Full screen keeps only a labelled Hint lightbulb and a visible Exit, beside the board.
  const tvBar = (
    <div className="tv-bar">
      {roomCodeLabel}
      <button className="tv-hint" onClick={openHints} disabled={!board || board.over}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3z" /></svg>
        <span>Hint</span>
      </button>
      <button className="tv-exit" title="Exit full screen (Esc)" onClick={tv.exit}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
        <span>Exit full screen</span>
      </button>
    </div>
  );

  if (status === "unavailable") return <MegaMessage title="Mega isn't available right now" />;
  if (inRoom && (status === "missing" || status === "full" || status === "forbidden")) {
    return <MegaMessage title={status === "full" ? "This room is full" : "This room has ended"} action="Play solo" onAction={() => navigate("/mega")} />;
  }

  const cells = board?.levels ? board.guesses.flatMap((g, gi) => g.w.map((w, k) => <i key={`${gi}-${k}`} style={{ background: `var(--c${board.levels![w] ?? 0})` }} />)) : null;
  const activeProposal = board?.voting_enabled && board?.proposal?.status === "pending" && !proposalElapsed ? board.proposal : null;
  // Match the server's immutable roster key, never an editable guest name.
  const proposerAppearance = activeProposal
    ? players.find((player) => player.name === activeProposal.proposer)?.appearance
    : null;
  const solvedCount = board?.solved.length ?? 0;
  const myAppearance = board?.guest_controls_enabled ? players.find((p) => p.you)?.appearance : null;
  const occupiedAvatars = new Set(players.flatMap((p) => !p.you && p.appearance?.kind === "guest" ? [p.appearance.avatar] : []));
  const roomBanner = inRoom && (
    <div className="room" role="region" aria-label="Co-op room">
      <div className="t"><strong>Playing together</strong>{status === "joining" ? "Joining…" : players.map((p, i) => (
        <span key={p.name}>{i ? " · " : ""}<span className="mega-room-player">
          {p.appearance && <MegaAvatar identity={p.appearance} />}
          <bdi>{p.appearance?.name ?? p.name}</bdi>{p.you ? " (you)" : ""}
        </span></span>
      ))}{status === "offline" ? " · Reconnecting…" : ""}</div>
      {roomCodeLabel}
      <button className="pill small" onClick={copyInvite} disabled={!roomId}>{copied ? "Copied!" : "Copy Invite Link"}</button>
    </div>
  );
  const byPlayer = inRoom && board ? players.map((p) => `${p.you ? "You" : (p.appearance?.name ?? p.name)} ${board.solved.filter((s) => s.by === p.name).length}`) : [];

  return (
    <div className={tv.on ? "mega-root is-tv" : "mega-root"} ref={rootRef} onKeyDown={onKeyDown}
      onFocus={(e) => { const n = (e.target as HTMLElement).closest?.("[data-nav]"); focusInGrid.current = !!n; if (n) setNavWord((n as HTMLElement).dataset.word ?? null); }}>
      {!tv.on && header}
      <main className="wrap" ref={mainRef}>
        <p className="note">Find 16 groups of 4 · <span className="rbkey" aria-hidden="true" />Rainbow word · <button className="linkish" onClick={openHelp}>How it works</button></p>

        <div className="stage" ref={stageRef} data-rainbow-clock={rainbowAnimated ? "" : undefined}>
          <div className="slot" ref={slotRef}>
            {!tv.on && roomBanner}
            {!tv.on && inRoom && myAppearance && <MegaIdentity identity={myAppearance} occupiedAvatars={occupiedAvatars} onSaveGuest={saveAppearance} />}
            {showLink && roomId && <input className="pill small" style={{ width: "100%", marginTop: 6, textAlign: "center" }} readOnly value={inviteLink(roomId)} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} autoFocus />}
            {board?.over && board.rainbow && (
              <div className="rbar" role="group" aria-label={`Rainbow: ${board.rainbow.name}`} style={{ marginTop: inRoom ? "var(--gap)" : undefined }}>
                <div className="bar-t">{board.rainbow.name} 🌈</div>
                <div className="bar-a">{alpha(board.rainbow.words).map((w, k) => <span key={w} className={`m${k ? " dot" : ""}`}>{w}</span>)}</div>
              </div>
            )}
          </div>

          {/* Solved groups leave the grid for the top: two per row, left then right, in the room's solve order. */}
          {board && board.solved.length + board.revealed.length > 0 && (
            <div className="solved" data-solved="" role="group" aria-label={`Solved groups: ${board.solved.length} of ${MEGA_GROUP_COUNT}`}>
              {[...board.solved.map((g) => ({ g, revealed: false })), ...board.revealed.map((g) => ({ g: g as MegaGroup, revealed: true }))].map(({ g, revealed }) => (
                <div key={`bar-${g.group}`} className="bar" data-bar={g.group} style={{ "--c": `var(--c${g.level})` } as CSSProperties} role="group"
                  aria-label={`${g.name}, ${MEGA_COLORS[g.level]}, level ${g.level} of 8${revealed ? ", revealed" : ""}${inRoom && g.by ? `, found by ${g.by === me ? "you" : playerLabel(players, g.by)}` : ""}`}>
                  <div className="bar-t"><span className="lvl" aria-hidden="true">{g.level}</span><span>{g.name}</span></div>
                  <div className="bar-a">{alpha(g.words).map((w, k) => (
                    <span key={w} className={`m${k ? " dot" : ""}`}><span className={marked.has(w) ? "rbw" : ""}>{w}</span>{marked.has(w) && <span className="sr"> (Rainbow word)</span>}</span>
                  ))}</div>
                  {inRoom && g.by && <div className="by" aria-hidden="true">{g.by === me ? "You" : playerLabel(players, g.by)}</div>}
                </div>
              ))}
            </div>
          )}

          <div className="grid" ref={gridRef} role="group" aria-label="Mega board, 8 by 8">
            {board && liveWords.map((w) => {
              const sel = selected.includes(w), rb = marked.has(w), f = fits[w];
              const color = Object.prototype.hasOwnProperty.call(paint, w) ? paint[w] : undefined;
              return (
                <button key={w} className={`tile${sel ? " is-sel" : ""}${rb ? " is-rbw" : ""}${lifted === w ? " is-lifted" : ""}`} data-tile="" data-nav="" data-word={w} data-paint={color}
                  style={color ? { "--paint": `var(--c${color})` } as CSSProperties : undefined}
                  aria-pressed={sel} aria-label={`${w}${rb ? ", Rainbow word" : ""}${color ? `, ${MEGA_COLORS[color]}` : ""}`} tabIndex={w === navTarget ? 0 : -1}
                  onClick={() => toggle(w)} onPointerDown={(e) => onTilePointerDown(e, w)}>
                  {rb && <span aria-hidden="true" className={`rainbow-face ${rainbowAnimated ? "rainbow-tile" : "rainbow-tile-static"}`} />}
                  <span className="w" style={{ fontSize: f ? `${f.px.toFixed(2)}px` : "11px" }}>{f?.parts ? <><span className="h">{f.parts[0]}</span><span className="t">{f.parts[1]}</span></> : w}</span>
                </button>
              );
            })}
          </div>
          {toast && <div className="toast" ref={toastRef} key={toast.id}>{toast.msg}</div>}
        </div>

        <TvRail on={tv.on}>
        {tv.on && tvBar}
        {tv.on && roomBanner}
        {board && !board.over && (
          <>
            <div className="status">
              <span>Mistakes remaining:</span>
              <span className="dots" aria-hidden="true">{Array.from({ length: maxMistakes }, (_, i) => <i key={i} className={i < left ? "" : "off"} />)}</span>
              <span className="sr">{left} of {maxMistakes}</span>
            </div>
            <MegaHintTray hints={board.hints} />
            <div className="controls" ref={controlsRef}>
              <button className="pill" onClick={shuffle}>Shuffle</button>
              <button className="pill" onClick={() => setSelected([])} disabled={!selected.length}>Deselect All</button>
              <button className="pill go" onClick={submit} disabled={selected.length !== 4 || !!activeProposal}>{board.voting_enabled ? "Propose" : "Submit"}</button>
            </div>
            <div className="paint-row" role="group" aria-label="Color palette">
              <button className="paint-tool" aria-label="Select mode" aria-pressed={paintMode === "select"} onClick={() => setPaintMode("select")}><MousePointer2 aria-hidden="true" /></button>
              {MEGA_COLORS.slice(1).map((color, i) => (
                <button key={color} className="paint-tool swatch" aria-label={`${color} paint`} aria-pressed={paintMode === i + 1}
                  style={{ "--paint": `var(--c${i + 1})` } as CSSProperties} onClick={() => setPaintMode(i + 1)} />
              ))}
              <button className="paint-tool" aria-label="Eraser" aria-pressed={paintMode === "eraser"} onClick={() => setPaintMode("eraser")}><Eraser aria-hidden="true" /></button>
            </div>
            <div className="spot-row">
              {inRoom
                ? <button className="linkish" onClick={() => navigate("/mega")}>Leave room</button>
                : <button className="spot" onClick={playWithFriends} disabled={creating}>Play With Friends</button>}
            </div>
          </>
        )}

        {board?.over && (
          <section className="results" ref={resultsRef} aria-label="Results">
            <h2>{solvedCount === MEGA_GROUP_COUNT ? (board.mistakes === 0 && !hintsUsed.length ? "Perfect!" : "Mega solved!") : "Out of mistakes"}</h2>
            <p>{solvedCount} of 16 groups · {board.mistakes} {board.mistakes === 1 ? "mistake" : "mistakes"}{hintsUsed.length ? ` · ${hintsUsed.length} ${hintsUsed.length === 1 ? "hint" : "hints"}` : ""}{byPlayer.length > 1 && <><br />{byPlayer.map((t, i) => <span key={i} className="nw">{i ? " · " : ""}{t}</span>)}</>}</p>
            <div className="rgrid" aria-hidden="true">{cells}</div>
            <div className="acts">
              {inRoom
                ? <><button className="pill solid" onClick={playWithFriends} disabled={creating}>New room</button><button className="linkish" onClick={() => navigate("/mega")}>Play solo</button></>
                : <button className="pill solid" onClick={restart}>Play again</button>}
            </div>
          </section>
        )}
        </TvRail>
        {activeProposal && (
          <MegaProposalCard key={activeProposal.id} proposal={activeProposal} proposer={proposerAppearance}
            voting={voting} onVote={(approve) => void vote(approve)} boardRef={gridRef}
            canCancel={players.some((player) => player.you && player.name === activeProposal.proposer)}
            cancelling={cancellingProposal === activeProposal.id}
            cancelError={cancelIssue?.id === activeProposal.id ? cancelIssue.message : undefined}
            onCancelProposal={() => void cancelProposal()} />
        )}
        <div className="sr" role="status" aria-live="polite">{live}</div>
      </main>

      {hintSheet && board && (
        <div className="sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) closeHints(); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="mega-hint-title" ref={sheetRef}>
            <h2 id="mega-hint-title">Want a hint?</h2>
            <p>{inRoom ? "Hints are shared: everyone in the room sees them. Each can be used once." : "Each hint can be used once."}</p>
            <div className="hint-opts">
              <button className="pill solid" onClick={() => void takeHint("small")} disabled={usedHint("small") || !board.hints.small_available}>{usedHint("small") ? "Small Hint used" : "Small Hint"}</button>
              <p>See one extra example word for each group still on the board.</p>
              <button className="pill solid" onClick={() => void takeHint("large")} disabled={usedHint("large") || !board.hints.large_available}>{usedHint("large") ? "Large Hint used" : "Large Hint"}</button>
              <p>{board.hints.large_available || usedHint("large") ? "See picture clues for the groups still on the board." : "Picture clues aren’t available for this puzzle yet."}</p>
            </div>
            <div className="close-row"><span /><button className="pill small" data-close="" onClick={closeHints}>No thanks</button></div>
          </div>
        </div>
      )}

      {help && (
        <div className="sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) closeHelp(); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="mega-help-title" ref={sheetRef}>
            <h2 id="mega-help-title">How to play Mega</h2>
            <ul>
              <li>64 words hide 16 groups of 4. Select four that connect, then Submit.</li>
              <li>You can make 8 mistakes.</li>
              <li>Each solved group shows its color and a level number: 1 is easiest, 8 is hardest. Two groups share each color.</li>
            </ul>
            <h3>The Rainbow</h3>
            <p>The 16 words with a rainbow background are the Rainbow: one from each group. You still find every group.</p>
            <h3>Play With Friends</h3>
            <p>Make a room and copy the invite link. Everyone shares the board and its order, the solved groups and the 8 mistakes; your selection is your own.</p>
            <h3>Hints</h3>
            <p>The light bulb offers a Small Hint (one extra example word for each group left) and a Large Hint (picture clues for the groups left). Each can be used once; in a room, everyone sees it.</p>
            <h3>Moving words</h3>
            <p>Drag a word to a new spot, or press Shift and an arrow key. Moving words never costs a mistake. In a room, a move or a Shuffle is shared when you let go.</p>
            <h3>Colors</h3>
            <div className="legend">{MEGA_COLORS.slice(1).map((c, i) => (
              <div key={c} style={{ background: `var(--c${i + 1})` }}><span className="lvl" aria-hidden="true">{i + 1}</span>{c}{i === 0 ? " · easiest" : i === 7 ? " · hardest" : ""}</div>
            ))}</div>
            <h3>Keyboard</h3>
            <p>Arrow keys move between words. Space or Enter uses the active palette tool. Shift + Left or Right moves a word.</p>
            <div className="close-row">
              {!inRoom ? <button className="pill small" onClick={restart}>New game</button> : <span />}
              <button className="pill small solid" data-close="" onClick={closeHelp}>Got it</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
