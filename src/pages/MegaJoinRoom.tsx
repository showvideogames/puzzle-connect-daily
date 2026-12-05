import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useGamePageTheme } from "@/hooks/useGamePageTheme";
import { resolveRoomCode } from "@/lib/mega/roomClient";
import "@/components/mega/mega.css";
import "./mega-archive.css";

export default function MegaJoinRoom() {
  useGamePageTheme();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const r = await resolveRoomCode(code);
    if ("room_id" in r) {
      navigate(`/mega/room/${r.room_id}`);
      return;
    }
    setBusy(false);
    setError(r.error === "rate-limited" ? "Too many attempts. Try again in a moment."
      : r.error === "offline" ? "Couldn't connect. Try again." : "That code is invalid or expired.");
  }
  return <div className="mega-root">
    <main className="wrap mega-archive mega-join">
      <Link to="/mega">← Mega Categories</Link>
      <h1>Join a Room</h1>
      <form onSubmit={join}>
        <label htmlFor="mega-room-code">Room code</label>
        <input id="mega-room-code" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={16}
          value={code} onChange={(e) => { setCode(e.target.value.toUpperCase()); setError(""); }} aria-invalid={!!error}
          aria-describedby={error ? "mega-room-error" : undefined} required />
        {error && <p id="mega-room-error" role="alert">{error}</p>}
        <button className="pill solid" disabled={busy}>{busy ? "Joining…" : "Join"}</button>
      </form>
    </main>
  </div>;
}
