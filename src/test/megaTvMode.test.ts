import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMegaTvMode } from "@/components/mega/useMegaTvMode";

// Mega full screen (TV) mode: the browser's Fullscreen API is faked here, since jsdom has none.
const root = document.documentElement as HTMLElement & { requestFullscreen?: () => Promise<void> };
let fsEl: Element | null = null;
Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fsEl });
const change = () => document.dispatchEvent(new Event("fullscreenchange"));
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const esc = () => act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });

afterEach(() => {
  fsEl = null;
  delete root.requestFullscreen;
  delete (document as { exitFullscreen?: unknown }).exitFullscreen;
  document.body.innerHTML = "";
});

describe("useMegaTvMode", () => {
  it("still shows the full screen layout when the browser has no Fullscreen API", () => {
    const { result } = renderHook(() => useMegaTvMode());
    act(() => result.current.enter());
    expect(result.current.on).toBe(true);
    act(() => result.current.exit());
    expect(result.current.on).toBe(false);
  });

  it("asks for real full screen and leaves when the browser leaves it (its own Esc)", async () => {
    root.requestFullscreen = vi.fn(async () => { fsEl = root; });
    const { result } = renderHook(() => useMegaTvMode());
    act(() => result.current.enter());
    await flush();
    expect(root.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(result.current.on).toBe(true);
    fsEl = null;
    act(change);
    expect(result.current.on).toBe(false);
  });

  it("Exit also exits real full screen", async () => {
    root.requestFullscreen = vi.fn(async () => { fsEl = root; });
    const exitFullscreen = vi.fn(async () => { fsEl = null; });
    (document as { exitFullscreen?: unknown }).exitFullscreen = exitFullscreen;
    const { result } = renderHook(() => useMegaTvMode());
    act(() => result.current.enter());
    await flush();
    act(() => result.current.exit());
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(result.current.on).toBe(false);
  });

  it("keeps the layout when full screen is refused, and Escape leaves", async () => {
    root.requestFullscreen = vi.fn(() => Promise.reject(new Error("denied")));
    const { result } = renderHook(() => useMegaTvMode());
    act(() => result.current.enter());
    await flush();
    expect(result.current.on).toBe(true);
    esc();
    expect(result.current.on).toBe(false);
  });

  it("Escape closes an open sheet first, not full screen", () => {
    document.body.innerHTML = '<div class="mega-root"><div class="sheet-bg"></div></div>';
    const { result } = renderHook(() => useMegaTvMode());
    act(() => result.current.enter());
    esc();
    expect(result.current.on).toBe(true);
    document.body.innerHTML = "";
    esc();
    expect(result.current.on).toBe(false);
  });
});
