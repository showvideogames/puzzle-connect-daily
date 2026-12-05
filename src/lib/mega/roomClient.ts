/**
 * Mega Categories rooms through Supabase RPCs (supabase/migrations/
 * 0016_mega_rooms.sql). Solo games are one-player rooms, so every game is
 * judged on the server and no board ships in the app.
 *
 * Stored in this browser, all under "rc-mega:": each room's random player
 * token (so a refresh, a restart or a later visit rejoins as the same guest)
 * and the id of the current solo game. Rainbow's own progress, stats and
 * sign-in keys are never read or written.
 *
 * Owner preview: opening /mega?preview=<key> keeps the key in this browser
 * (rc-mega:preview), removes it from the address bar, and sends it when a
 * game is created, so a board the founder set to 'preview' can be played
 * before it goes live. Without the key such a board is unavailable.
 *
 * Every write carries a request id and is retried with the SAME id after a
 * dropped connection; the server applies it at most once.
 */
import type { MegaGuestIdentity, MegaRoomIdentity } from "@/components/mega/megaIdentityModel";
import { megaGuestCreationOn, megaVotingCreationOn } from "./megaFlag";
import { supabase } from "@/integrations/supabase/client";

export const MEGA_SOLO_KEY = "rc-mega:solo:v2";
export const MEGA_PREVIEW_KEY = "rc-mega:preview";
export const megaPlayerKey = (roomId: string) => `rc-mega:room:${roomId}:player`;

export type MegaGroup = { group: number; name: string; level: number; words: string[]; by?: string };
export type MegaProposal = {
  id: string; proposer: string; words: string[]; status: "pending" | "accepted" | "rejected" | "cancelled";
  expires_at: string; remaining_ms: number; yes: number; no: number; required: number;
  can_vote: boolean; result?: GuessResult;
};
export type MegaHintKind = "small" | "full" | "large";
export type MegaHints = {
  used: { kind: MegaHintKind; by: string }[];
  small_available: boolean;
  small: string[] | null;
  full: string[] | null; // for older clients; the new tray never renders category names
  small_chips?: { level: number; word: string }[] | null;
  large_available?: boolean;
  large_chips?: { level: number; emoji: string[] }[] | null;
};
export type RoomSnapshot = {
  room_id: string;
  mode: "room" | "solo";
  voting_enabled?: boolean;
  guest_controls_enabled?: boolean;
  version: number;
  paint?: Record<string, number> | null;
  order: string[];
  marked: string[];
  solved: (MegaGroup & { by: string })[];
  revealed: MegaGroup[];
  mistakes: number;
  max_mistakes: number;
  guesses: { w: string[]; ok: boolean; by: string }[];
  over: boolean;
  shuffles: number;
  shuffled_by: string | null;
  hints: MegaHints;
  rainbow: { name: string; words: string[] } | null;
  levels: Record<string, number> | null;
  players: { name: string; you: boolean; appearance?: MegaRoomIdentity | null }[];
  proposal?: MegaProposal | null;
};

export type RoomError = "missing" | "full" | "forbidden" | "invalid" | "unavailable" | "offline" | "vote-required" | "avatar-taken";
export type GuessResult = "solved" | "one-away" | "incorrect" | "already-guessed" | "already-solved" | "over";

type Call = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const call = supabase.rpc.bind(supabase) as unknown as Call;

function read(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function write(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* a private window still plays this visit */ } }
const memory = new Map<string, string>();
const tokenFor = (roomId: string) => memory.get(roomId) ?? read(megaPlayerKey(roomId));
function keepToken(roomId: string, token: string) { memory.set(roomId, token); write(megaPlayerKey(roomId), token); }

/** Runs once, when the Mega chunk loads on /mega: keep a ?preview= key and clean the URL. */
function takeUrlPreview(): boolean {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("preview")) return false;
    const key = url.searchParams.get("preview") ?? "";
    url.searchParams.delete("preview");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) return false;
    write(MEGA_PREVIEW_KEY, key);
    return true;
  } catch { return false; }
}
let openedWithPreview = typeof window !== "undefined" && takeUrlPreview();
/** True until a game has been started for a preview link opened in this visit. */
export const previewLinkPending = () => openedWithPreview;
export function previewLinkHandled() { openedWithPreview = false; }

const soloKey = (slug?: string) => slug ? `${MEGA_SOLO_KEY}:archive:${slug}` : MEGA_SOLO_KEY;
export function soloRoomId(slug?: string): string | null { const v = read(soloKey(slug)); return v && /^[a-f0-9]{12}$/.test(v) ? v : null; }
export function setSoloRoomId(id: string, slug?: string) { write(soloKey(slug), id); }

export type ArchiveEntry = { slug: string; title: string };
export function listArchive() {
  const preview = read(MEGA_PREVIEW_KEY);
  return rpc<{ entries: ArchiveEntry[] }>("mega_archive", preview ? { _preview: preview } : {});
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T | { error: RoomError }> {
  try {
    const { data, error } = await call(fn, args);
    if (error || !data || typeof data !== "object") return { error: "offline" };
    return data as T;
  } catch {
    return { error: "offline" };
  }
}
/** Retries a dropped write with the same request id: the server applies it once. */
async function write3<T>(fn: string, args: Record<string, unknown>): Promise<T | { error: RoomError }> {
  let r = await rpc<T>(fn, args);
  for (let i = 1; i < 3 && "error" in (r as object) && (r as { error: RoomError }).error === "offline"; i++) {
    await new Promise((res) => setTimeout(res, 400 * i));
    r = await rpc<T>(fn, args);
  }
  return r;
}
const rid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(16)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`);

type Joined = { player_token: string; snapshot: RoomSnapshot };

export async function createRoom(mode: "room" | "solo", archiveSlug?: string): Promise<Joined | { error: RoomError }> {
  const preview = read(MEGA_PREVIEW_KEY);
  const args = { _mode: mode, ...(preview ? { _preview: preview } : {}) };
  const voting = mode === "room" && megaVotingCreationOn();
  const guest = mode === "room" && megaGuestCreationOn();
  const r = voting || guest
    ? await rpc<Joined>("mega_create_configured_room", { _voting: voting, _guest: guest, ...(archiveSlug ? { _slug: archiveSlug } : {}), ...(preview ? { _preview: preview } : {}) })
    : archiveSlug
    ? await rpc<Joined>("mega_create_archive_room", { ...args, _slug: archiveSlug })
    : await rpc<Joined>("mega_create_room", args);
  if ("player_token" in r) keepToken(r.snapshot.room_id, r.player_token);
  return r;
}

export async function joinRoom(roomId: string): Promise<Joined | { error: RoomError }> {
  const r = await rpc<Joined>("mega_join_room", { _room: roomId, _token: tokenFor(roomId) });
  if ("player_token" in r) keepToken(roomId, r.player_token);
  return r;
}

/** The room if it changed after `after`; {unchanged: true} otherwise. */
export function pollRoom(roomId: string, after: number, active?: boolean) {
  const args = { _room: roomId, _token: tokenFor(roomId), _after: after };
  return rpc<{ snapshot: RoomSnapshot } | { unchanged: true; version: number }>(
    active === undefined ? "mega_room_state" : "mega_coop_state", active === undefined ? args : { ...args, _active: active });
}

type Write<R> = { result: R; snapshot: RoomSnapshot; replayed?: boolean };
export const sendGuess = (roomId: string, words: string[]) =>
  write3<Write<GuessResult>>("mega_guess", { _room: roomId, _token: tokenFor(roomId), _words: words, _request: rid() });
type ProposalResult = "pending" | "accepted" | "rejected" | "closed" | "expired" | "ineligible" | "cooldown";
export const sendProposal = (roomId: string, words: string[]) =>
  write3<Write<ProposalResult>>("mega_propose", { _room: roomId, _token: tokenFor(roomId), _words: words, _request: rid() });
export const sendVote = (roomId: string, proposalId: string, approve: boolean) =>
  write3<Write<ProposalResult>>("mega_vote", { _room: roomId, _token: tokenFor(roomId), _proposal: proposalId, _approve: approve, _request: rid() });
export type CancelProposalResult = "cancelled" | "already-decided" | "stale" | "not-proposer";
export const sendCancelProposal = (roomId: string, proposalId: string) =>
  write3<Write<CancelProposalResult> & { proposal_id: string }>("mega_cancel_proposal", {
    _room: roomId, _token: tokenFor(roomId), _proposal: proposalId, _request: rid(),
  });
export const saveRoomAppearance = (roomId: string, guest: MegaGuestIdentity) =>
  rpc<Write<"saved"> | { error: "avatar-taken"; snapshot: RoomSnapshot }>("mega_set_appearance",
    { _room: roomId, _token: tokenFor(roomId), _name: guest.name, _avatar: guest.avatar });
export const sendMove = (roomId: string, word: string, before: string | null) =>
  write3<Write<"moved" | "stale" | "over">>("mega_move", { _room: roomId, _token: tokenFor(roomId), _word: word, _before: before, _request: rid() });
export const sendShuffle = (roomId: string) =>
  write3<Write<"shuffled" | "over">>("mega_shuffle", { _room: roomId, _token: tokenFor(roomId), _request: rid() });
export const sendHint = (roomId: string, kind: "small" | "large") =>
  write3<Write<"used" | "already-used" | "unavailable" | "over">>("mega_hint", { _room: roomId, _token: tokenFor(roomId), _kind: kind, _request: rid() });

// Explicit colors tolerate dropped responses; 0 is an eraser, not a toggle.
export const sendPaint = (roomId: string, word: string, color: number) =>
  write3<Write<"painted" | "stale"> | { result: "cooldown" }>("mega_paint", {
    _room: roomId, _token: tokenFor(roomId), _word: word, _color: color, _request: rid(),
  });

export function inviteLink(roomId: string): string {
  return `${window.location.origin}/mega/room/${encodeURIComponent(roomId)}`;
}

export function getRoomCode(roomId: string) {
  return rpc<{ code: string; expires_in_ms: number }>("mega_get_room_code", { _room: roomId, _token: tokenFor(roomId) });
}

/**
 * Codes use Crockford's base 32 (no I, L, O or U), so a letter O typed for a zero, or
 * I/L typed for a one, still means the same code. Spaces and dashes are ignored.
 */
export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** AbortSignal.timeout is missing before Safari 16 (and in jsdom): fall back to a controller. */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

export async function resolveRoomCode(raw: string): Promise<{ room_id: string } | { error: RoomError | "rate-limited" }> {
  const code = normalizeRoomCode(raw);
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(code)) return { error: "invalid" };
  try {
    const response = await fetch("/api/mega-room-code", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }), signal: timeoutSignal(8000),
    });
    if (response.status === 429) return { error: "rate-limited" };
    if (response.status === 400 || response.status === 404) return { error: "invalid" };
    if (!response.ok) return { error: "offline" };
    const result: { room_id?: unknown } = await response.json();
    if (typeof result.room_id !== "string" || !/^[a-f0-9]{12}$/.test(result.room_id)) {
      return { error: "offline" };
    }
    return { room_id: result.room_id };
  } catch {
    return { error: "offline" };
  }
}
