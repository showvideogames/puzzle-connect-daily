import { useCallback, useEffect, useRef, useState } from "react";
import { sendPaint, type RoomSnapshot } from "./roomClient";
import { applyPaintQueue, paintFromRoom, type PaintJob } from "./roomPaintModel";
type Notice = (text: string) => void;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 160));
export function useMegaRoomPaint(roomId: string, board: RoomSnapshot | null, applySnapshot: (snapshot: RoomSnapshot, fromMe?: boolean) => void, showToast: Notice) {
  const [local, setLocal] = useState<PaintJob[]>([]);
  const [ack, setAck] = useState<RoomSnapshot | null>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const ackRef = useRef<RoomSnapshot | null>(null);
  const queue = useRef(new Map<string, PaintJob>());
  const inFlight = useRef<PaintJob | null>(null);
  const generation = useRef(0);
  const draining = useRef(false);
  const sync = useCallback(() => setLocal([...(inFlight.current ? [inFlight.current] : []), ...queue.current.values()]), []);
  useEffect(() => {
    queue.current.clear();
    inFlight.current = null;
    draining.current = false;
    ackRef.current = null;
    setLocal([]);
    setAck(null);
    return () => { ++generation.current; };
  }, [roomId]);
  const paint = useCallback((word: string, mode: number | "eraser") => {
    const current = boardRef.current;
    if (!current || current.room_id !== roomId || current.over || !current.order.includes(word)) return;
    if (current.paint == null) { showToast("Shared colors aren’t available in this room yet."); return; }
    if (mode !== "eraser" && (!Number.isInteger(mode) || mode < 1 || mode > 8)) return;
    const drawn = applyPaintQueue(paintFromRoom(current, ackRef.current), [
      ...(inFlight.current ? [inFlight.current] : []), ...queue.current.values(),
    ]);
    const old = Object.prototype.hasOwnProperty.call(drawn, word) ? drawn[word] : 0;
    const color = mode === "eraser" || old === mode ? 0 : mode;
    if (old === color) return;
    queue.current.set(word, { word, color });
    sync();
    if (draining.current) return;
    draining.current = true;
    const visit = generation.current;
    void (async () => {
      while (visit === generation.current && queue.current.size) {
        const next = queue.current.values().next().value as PaintJob;
        queue.current.delete(next.word);
        inFlight.current = next;
        let reply = await sendPaint(roomId, next.word, next.color);
        if (visit !== generation.current) return;
        if ("result" in reply && reply.result === "cooldown") {
          await pause();
          if (visit !== generation.current) return;
          reply = await sendPaint(roomId, next.word, next.color);
          if (visit !== generation.current) return;
        }
        if ("snapshot" in reply) {
          if (reply.snapshot.version >= (ackRef.current?.version ?? 0)) {
            ackRef.current = reply.snapshot;
            setAck(reply.snapshot);
          }
          applySnapshot(reply.snapshot, true);
        } else showToast("That color didn’t sync. Try the tile again.");
        inFlight.current = null;
        sync();
        await pause();
        if (visit !== generation.current) return;
      }
      draining.current = false;
    })();
  }, [roomId, applySnapshot, showToast, sync]);
  return { colors: applyPaintQueue(paintFromRoom(board, ack), local), paint };
}
