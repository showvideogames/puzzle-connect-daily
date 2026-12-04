export type TilePaint = Record<string, number>;
export type PaintJob = { word: string; color: number };
type PaintSnapshot = { room_id: string; version: number; paint?: TilePaint | null };
export function paintFromRoom(board: PaintSnapshot | null, ack: PaintSnapshot | null): TilePaint {
  return (board && ack?.room_id === board.room_id && ack.version > board.version ? ack.paint : board?.paint) ?? {};
}
export function applyPaintQueue(base: TilePaint, pending: Iterable<PaintJob>): TilePaint {
  const next: TilePaint = Object.assign(Object.create(null), base);
  for (const { word, color } of pending) {
    if (color === 0) delete next[word];
    else if (Number.isInteger(color) && color >= 1 && color <= 8) next[word] = color;
  }
  return next;
}
