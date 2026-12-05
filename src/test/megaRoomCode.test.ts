import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeRoomCode, resolveRoomCode } from "@/lib/mega/roomClient";

// Mega room codes: the browser only ever asks the room-code gateway, with a
// cleaned-up code, and passes back nothing but a well-formed room id.
afterEach(() => { vi.unstubAllGlobals(); });

function stubFetch(status: number, body: unknown = {}) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const sentCode = (fetch: ReturnType<typeof stubFetch>) =>
  JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).code;

describe("normalizeRoomCode", () => {
  it("ignores spaces, dashes and letter case", () => {
    expect(normalizeRoomCode(" abcd-2345 ")).toBe("ABCD2345");
    expect(normalizeRoomCode("ab cd 23 45")).toBe("ABCD2345");
  });
  it("reads a typed letter O as zero and I or L as one (Crockford base 32)", () => {
    expect(normalizeRoomCode("o0Oo1iIL")).toBe("00001111");
  });
  it("leaves other characters alone, so they are still refused", () => {
    expect(normalizeRoomCode("UUUU2345")).toBe("UUUU2345");
  });
});

describe("resolveRoomCode", () => {
  it("never calls the gateway for something that cannot be a code", async () => {
    const fetch = stubFetch(200, { room_id: "0123456789ab" });
    for (const raw of ["", "ABC", "ABCD23456", "UUUU2345", "ABCD#345"]) {
      expect(await resolveRoomCode(raw)).toEqual({ error: "invalid" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("posts the cleaned-up code to the gateway and returns the room", async () => {
    const fetch = stubFetch(200, { room_id: "0123456789ab" });
    expect(await resolveRoomCode("onyv-nob1")).toEqual({ room_id: "0123456789ab" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe("/api/mega-room-code");
    expect(sentCode(fetch)).toBe("0NYVN0B1");
  });

  it("maps the gateway's answers to what the join page shows", async () => {
    stubFetch(429, { error: "rate-limited" });
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "rate-limited" });
    stubFetch(404, { error: "invalid" });
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "invalid" });
    stubFetch(400, { error: "invalid" });
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "invalid" });
    stubFetch(503, { error: "offline" });
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "offline" });
  });

  it("refuses a reply that is not exactly a room id", async () => {
    stubFetch(200, { room_id: "../../admin" });
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "offline" });
    stubFetch(200, {});
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "offline" });
  });

  it("gives up on a gateway that never answers, even without AbortSignal.timeout", async () => {
    vi.useFakeTimers();
    try {
      const original = AbortSignal.timeout;
      // Safari before 16 has no AbortSignal.timeout.
      Object.defineProperty(AbortSignal, "timeout", { configurable: true, writable: true, value: undefined });
      vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })));
      const pending = resolveRoomCode("ABCD2345");
      await vi.advanceTimersByTimeAsync(8000);
      expect(await pending).toEqual({ error: "offline" });
      Object.defineProperty(AbortSignal, "timeout", { configurable: true, writable: true, value: original });
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a dropped connection as offline", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    expect(await resolveRoomCode("ABCD2345")).toEqual({ error: "offline" });
  });
});
