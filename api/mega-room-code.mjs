import pg from "pg";
import { makeRoomCodeHandler } from "../server/mega-room-code-handler.mjs";

let pool;
async function resolve(code, bucket) {
  if (!pool) {
    const url = new URL(process.env.MEGA_ROOM_CODE_DATABASE_URL ?? "");
    const ca = process.env.MEGA_ROOM_CODE_DATABASE_CA;
    // Require independently configured TLS root and verify the real host.
    // Reject connection-string SSL overrides; this login is gateway-only.
    if (!ca || url.protocol !== "postgresql:" || url.search || url.hash
        || url.pathname !== "/postgres" || url.port !== "5432"
        || !/^mega_room_code_runtime\.[a-z0-9]{20}$/.test(url.username) || !url.password
        || !url.hostname.endsWith(".pooler.supabase.com")) return null;
    pool = new pg.Pool({
      connectionString: url.toString(), ssl: { ca, rejectUnauthorized: true },
      connectionTimeoutMillis: 3500, query_timeout: 4000, statement_timeout: 3000,
      idleTimeoutMillis: 5000, max: 2,
    });
    pool.on("error", () => { /* pool discards the failed idle connection */ });
  }
  const r = await pool.query("select public.mega_resolve_room_code($1,$2) as value", [code,bucket]);
  return r.rows[0]?.value;
}
export default makeRoomCodeHandler({ resolve });
