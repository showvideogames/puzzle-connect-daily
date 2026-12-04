import type { CSSProperties } from "react";
import type { MegaHints } from "@/lib/mega/roomClient";

const hintColor = (level: number): CSSProperties | undefined =>
  Number.isInteger(level) && level >= 1 && level <= 8
    ? { "--picture-hint-color": `var(--c${level})` } as CSSProperties : undefined;

export function MegaHintTray({ hints }: { hints: MegaHints }) {
  // This second guard holds even if a server sends fields prematurely.
  const words = hints.used.some((h) => h.kind === "small")
    ? hints.small_chips ?? hints.small?.map((word) => ({ word, level: 0 })) ?? [] : [];
  const pictures = hints.used.some((h) => h.kind === "large") ? hints.large_chips ?? [] : [];
  if (!words.length && !pictures.length) return null;
  return <div className="hints" role="group" aria-label="Hints" data-hints="">
    {!!words.length && <div className="mega-hint-chips" data-hint="small" role="group" aria-label="Small Hint">
      {words.map(({ word, level }, i) => <span className="mega-word-hint-chip" key={i} style={hintColor(level)}>{word}</span>)}
    </div>}
    {!!pictures.length && <div className="mega-hint-chips" data-hint="large" role="group" aria-label="Large Hint">
      {pictures.map(({ emoji, level }, i) => <span className="picture-hint-chip" key={i} style={hintColor(level)}>
        <span className="picture-hint-content">{emoji.join(" ")}</span>
      </span>)}
    </div>}
  </div>;
}
