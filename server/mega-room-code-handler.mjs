import { createHmac } from "node:crypto";
import { isIP, SocketAddress } from "node:net";

const CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const ID = /^[a-f0-9]{12}$/;
const WINDOW_MS = 3_600_000;
function networkKey(address) {
  if (typeof address !== "string" || !isIP(address)) return null;
  if (isIP(address) === 4) return address;
  const normalized = SocketAddress.parse(`[${address}]:0`)?.address;
  if (!normalized) return null;
  if (normalized.startsWith("::ffff:") && isIP(normalized.slice(7)) === 4) return normalized.slice(7);
  const [left, right] = normalized.split("::");
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  const groups = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  return groups.slice(0, 4).map(x => Number.parseInt(x, 16).toString(16)).join(":") + "::/64";
}
export function makeRoomCodeHandler({ resolve, env = process.env, now = Date.now }) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    const respond = (status, body) => res.status(status).json(body);
    if (env.MEGA_ROOM_CODES_GATEWAY !== "on") return respond(404, { error: "unavailable" });
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return respond(405, { error: "invalid" });
    }
    const headers = req.headers ?? {};
    const type = typeof headers["content-type"] === "string" ? headers["content-type"].split(";")[0] : "";
    if (type !== "application/json" || Number(headers["content-length"]) > 128) {
      return respond(400, { error: "invalid" });
    }
    let body = req.body;
    if (typeof body === "string" && body.length <= 128) {
      try { body = JSON.parse(body); } catch { return respond(400, { error: "invalid" }); }
    }
    if (!body || typeof body !== "object" || Object.keys(body).length !== 1
        || typeof body.code !== "string" || body.code.length !== 8 || !CODE.test(body.code)) {
      return respond(400, { error: "invalid" });
    }

    // Trust the platform header only on Vercel. Never use a browser-supplied
    // identifier, and never log a raw address or room code.
    const network = env.VERCEL === "1" ? networkKey(headers["x-vercel-forwarded-for"]) : null;
    const key = env.MEGA_ROOM_CODE_RATE_KEY;
    if (!network || !key || !/^[a-f0-9]{64}$/.test(key)) return respond(503, { error: "offline" });
    const bucket = createHmac("sha256", Buffer.from(key, "hex"))
      .update(`mega-room-code:v1:${Math.floor(now() / WINDOW_MS)}:${network}`).digest("hex");
    try {
      const result = await resolve(body.code, bucket);
      if (result?.error === "rate-limited") {
        res.setHeader("Retry-After", "30");
        return respond(429, { error: "rate-limited" });
      }
      if (result?.error === "invalid") return respond(404, { error: "invalid" });
      if (typeof result?.room_id === "string" && ID.test(result.room_id)) {
        return respond(200, { room_id: result.room_id });
      }
    } catch { /* no raw provider errors or request details in output */ }
    return respond(503, { error: "offline" });
  };
}
