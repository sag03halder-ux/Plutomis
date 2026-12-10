import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchMe, invalidateMe, ME_REUSE_MS } from "@/lib/me-cache";

const ok = (data: any = { id: "u1" }) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) }) as any;

describe("fetchMe", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    invalidateMe();
    fetchMock = vi.fn().mockResolvedValue(ok());
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("makes one request for callers that ask at the same moment (was: five on every page load)", async () => {
    const all = await Promise.all([fetchMe(), fetchMe(), fetchMe(), fetchMe(), fetchMe()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(all.every((b) => b.data.id === "u1")).toBe(true);
  });

  it("reuses the answer for a short while and asks again after it", async () => {
    await fetchMe({ now: 1_000 });
    await fetchMe({ now: 1_000 + ME_REUSE_MS - 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // the cache clock is real time inside, so move past the window by invalidating the stored time with a later call
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + ME_REUSE_MS + 1000);
    await fetchMe();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("force asks again at once and returns the new profile (after a seat change, a name change)", async () => {
    await fetchMe();
    fetchMock.mockResolvedValue(ok({ id: "u1", active_seats: 5 }));
    const fresh = await fetchMe({ force: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fresh.data.active_seats).toBe(5);
    expect((await fetchMe()).data.active_seats).toBe(5);
  });

  it("invalidateMe drops the stored answer (signing in or out)", async () => {
    await fetchMe();
    invalidateMe();
    await fetchMe();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed answer", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ success: false, error: { message: "no" } }) } as any);
    const bad = await fetchMe();
    expect(bad.success).toBe(false);
    const good = await fetchMe();
    expect(good.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not keep a network failure, and the next caller can try again", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchMe()).rejects.toThrow("offline");
    await expect(fetchMe()).resolves.toMatchObject({ success: true });
  });

  it("an answer that was in flight when the cache was invalidated is not stored", async () => {
    let release: (v: any) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const first = fetchMe();
    invalidateMe();
    release(ok({ id: "old-user" }));
    await first;
    fetchMock.mockResolvedValue(ok({ id: "new-user" }));
    expect((await fetchMe()).data.id).toBe("new-user");
  });
});
