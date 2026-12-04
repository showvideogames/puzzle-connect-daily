import { useCallback, useEffect, useRef, useState } from "react";

type FullscreenTarget = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FullscreenDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };

const fullscreenElement = () => {
  const d = document as FullscreenDoc;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
};

/**
 * Mega TV mode, after CrossPuns: a big-screen layout of the same game, entered
 * from the header. It also asks the browser for real full screen where it can.
 * When full screen is missing (iPhone) or refused, the TV layout still fills the
 * window. Leaving full screen (the browser's own Esc) leaves TV mode too, and
 * Escape leaves it when the browser is not full screen. It is purely local: no
 * state, URL, storage or network change.
 */
export function useMegaTvMode() {
  const [on, setOn] = useState(false);
  const wentFullscreen = useRef(false);

  useEffect(() => {
    const onChange = () => {
      if (!fullscreenElement() && wentFullscreen.current) {
        wentFullscreen.current = false;
        setOn(false);
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const enter = useCallback(() => {
    setOn(true);
    if (fullscreenElement()) return;
    const root = document.documentElement as FullscreenTarget;
    const request = root.requestFullscreen?.bind(root) ?? root.webkitRequestFullscreen?.bind(root);
    if (!request) return; // no Fullscreen API: the TV layout alone
    try {
      Promise.resolve(request())
        .then(() => { wentFullscreen.current = true; })
        .catch(() => { /* refused: the TV layout still applies */ });
    } catch { /* older engines throw instead of rejecting */ }
  }, []);

  const exit = useCallback(() => {
    setOn(false);
    if (!fullscreenElement()) return;
    wentFullscreen.current = false;
    const d = document as FullscreenDoc;
    try {
      Promise.resolve(d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen?.()).catch(() => {});
    } catch { /* already left */ }
  }, []);

  // Escape leaves TV mode — unless a sheet or a tile drag already handled it.
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".mega-root .tile.is-lifted, .mega-root .sheet-bg")) return;
      exit();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [on, exit]);

  // Leaving the page (route change, unmount) never leaves the browser stuck in full screen.
  useEffect(() => () => {
    if (wentFullscreen.current && fullscreenElement()) {
      const d = document as FullscreenDoc;
      try { Promise.resolve(d.exitFullscreen?.()).catch(() => {}); } catch { /* ignore */ }
    }
  }, []);

  return { on, enter, exit, toggle: on ? exit : enter };
}
