/**
 * Mega Categories board helpers for the page. The server (supabase/migrations/
 * 0016_mega_rooms.sql) judges every guess and owns the shared order; these
 * only mirror its move rule so a drag can preview where a word will land.
 * No board content here.
 */
export const alpha = (a: readonly string[]): string[] => [...a].sort((x, y) => x.localeCompare(y));
export const keyOf = (a: readonly string[]): string => alpha(a).join("|");

/**
 * Moves `word` so it sits just before `before` among the live words
 * (before = null: after the last one), as mega_move does. Includes marked Rainbow words still on
 * the grid (`live`). Returns the new full
 * order, or null when the move doesn't apply or changes nothing.
 */
export function moveWord(order: readonly string[], live: ReadonlySet<string>, word: unknown, before: unknown): string[] | null {
  const unlocked = (w: string) => live.has(w);
  if (typeof word !== "string" || !unlocked(word)) return null;
  if (before !== null && (typeof before !== "string" || !unlocked(before) || before === word)) return null;
  const movable = order.filter(unlocked);
  const rest = movable.filter((w) => w !== word);
  const at = before === null ? rest.length : rest.indexOf(before as string);
  if (at < 0) return null;
  rest.splice(at, 0, word);
  if (rest.every((w, i) => w === movable[i])) return null;
  let k = 0;
  return order.map((w) => (unlocked(w) ? rest[k++] : w));
}
