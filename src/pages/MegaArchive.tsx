import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useGamePageTheme } from "@/hooks/useGamePageTheme";
import { listArchive, soloRoomId, type ArchiveEntry } from "@/lib/mega/roomClient";
import "@/components/mega/mega.css";
import "./mega-archive.css";

export default function MegaArchive() {
  useGamePageTheme();
  const [entries, setEntries] = useState<ArchiveEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void listArchive().then((r) => {
      if (!active) return;
      if ("error" in r) setFailed(true);
      else setEntries(r.entries);
    });
    return () => { active = false; };
  }, [attempt]);

  return <div className="mega-root">
    <main className="wrap mega-archive">
      <Link to="/mega">← Mega Categories</Link>
      <h1>Mega Archive</h1>
      {failed ? <div role="status">Couldn't load the archive. <button onClick={() => {
        setFailed(false); setAttempt((n) => n + 1);
      }}>Try again</button></div> :
        entries === null ? <p role="status">Loading…</p> :
        entries.length === 0 ? <p>No puzzles yet.</p> :
        <ul>{entries.map(({ slug, title }) => <li key={slug}>
          <Link to={`/mega/archive/${slug}`}>
            <span>{title}</span><span>{soloRoomId(slug) ? "Resume" : "Play"}</span>
          </Link>
        </li>)}</ul>}
    </main>
  </div>;
}
