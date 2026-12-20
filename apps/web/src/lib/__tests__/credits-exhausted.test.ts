// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bodyIsCreditsExhausted, CREDITS_EXHAUSTED_EVENT, inspectResponse, isCreditsExhaustedMessage, watchFetchForCreditsExhausted } from "../credits-exhausted";

const API = "https://api.example.test";
const credits402 = () => new Response(JSON.stringify({ success: false, error: "Your workspace has used all of its AI credits.", code: "ai_credits_exhausted" }), { status: 402, headers: { "Content-Type": "application/json" } });
const listen = () => { const got: string[] = []; const fn = (e: Event) => got.push((e as CustomEvent).detail.message); window.addEventListener(CREDITS_EXHAUSTED_EVENT, fn); return { got, stop: () => window.removeEventListener(CREDITS_EXHAUSTED_EVENT, fn) }; };

let l: ReturnType<typeof listen>;
beforeEach(() => { l = listen(); });
afterEach(() => l.stop());

describe("bodyIsCreditsExhausted", () => {
  it("reads the code from both error shapes and ignores everything else", () => {
    expect(bodyIsCreditsExhausted({ code: "ai_credits_exhausted" })).toBe(true);
    expect(bodyIsCreditsExhausted({ error: { code: "ai_credits_exhausted", message: "x" } })).toBe(true);
    expect(bodyIsCreditsExhausted({ error: { code: "minutes_cap_reached" } })).toBe(false);
    expect(bodyIsCreditsExhausted({ error: "Your workspace has used all of its AI credits." })).toBe(false); // text alone is not enough, only the code
    expect(bodyIsCreditsExhausted(null)).toBe(false);
    expect(bodyIsCreditsExhausted("ai_credits_exhausted")).toBe(false);
  });
});

describe("inspectResponse", () => {
  it("raises the event with the server's message for a 402 with the code from our API", async () => {
    expect(await inspectResponse(credits402(), `${API}/api/v1/ai/draft-post`, API)).toBe(true);
    expect(l.got).toEqual(["Your workspace has used all of its AI credits."]);
  });

  it("does not fire for another 402 (the meeting minutes cap, a failed trial payment) or for any other status", async () => {
    const minutes = new Response(JSON.stringify({ success: false, error: { code: "minutes_cap_reached", message: "Minutes used" } }), { status: 402 });
    expect(await inspectResponse(minutes, `${API}/api/v1/meeting-notes/x`, API)).toBe(false);
    expect(await inspectResponse(new Response(JSON.stringify({ success: false, code: "trial_payment_failed" }), { status: 402 }), `${API}/api/v1/billing/x`, API)).toBe(false);
    expect(await inspectResponse(new Response(JSON.stringify({ code: "ai_credits_exhausted" }), { status: 500 }), `${API}/api/v1/ai/x`, API)).toBe(false);
    expect(await inspectResponse(new Response("not json", { status: 402 }), `${API}/api/v1/ai/x`, API)).toBe(false);
    expect(l.got).toEqual([]);
  });

  it("does not fire for Pluto's own chat route (it shows the state itself) but does for its other routes", async () => {
    expect(await inspectResponse(credits402(), `${API}/api/v1/agent/chat`, API)).toBe(false);
    expect(l.got).toEqual([]);
    expect(await inspectResponse(credits402(), `${API}/api/v1/copilot/plans/1/run`, API)).toBe(true);
    expect(l.got).toHaveLength(1);
  });

  it("ignores another origin and non-API paths", async () => {
    expect(await inspectResponse(credits402(), "https://other.example.test/api/v1/ai/x", API)).toBe(false);
    expect(await inspectResponse(credits402(), `${API}/something/else`, API)).toBe(false);
    expect(l.got).toEqual([]);
  });

  it("works with relative API urls (an empty API base) and leaves the response body unread for the caller", async () => {
    const res = credits402();
    expect(await inspectResponse(res, "/api/v1/ai/generate?x=1", "")).toBe(true);
    expect(res.bodyUsed).toBe(false);
    expect((await res.json()).code).toBe("ai_credits_exhausted");
  });
});

describe("watchFetchForCreditsExhausted", () => {
  it("wraps fetch once, hands every response back unchanged, and tells the app about a credits 402", async () => {
    const calls: string[] = [];
    const fake = vi.fn(async (input: RequestInfo | URL) => { calls.push(String(input)); return String(input).includes("/ai/") ? credits402() : new Response(JSON.stringify({ ok: 1 }), { status: 200 }); });
    const win = { fetch: fake, dispatchEvent: (e: Event) => window.dispatchEvent(e) } as unknown as Window & typeof globalThis;
    watchFetchForCreditsExhausted(API, win);
    const once = win.fetch;
    watchFetchForCreditsExhausted(API, win); // a second install must not wrap again
    expect(win.fetch).toBe(once);

    const ok = await win.fetch(`${API}/api/v1/leads`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: 1 });
    expect(l.got).toEqual([]);

    const bad = await win.fetch(`${API}/api/v1/ai/draft-post`, { method: "POST" });
    expect(bad.status).toBe(402);
    await vi.waitFor(() => expect(l.got).toHaveLength(1));
    expect((await bad.json()).code).toBe("ai_credits_exhausted");
    expect(fake).toHaveBeenCalledTimes(2);
  });

  it("a failing inspection never breaks the request", async () => {
    const win = { fetch: vi.fn(async () => { const r = credits402(); vi.spyOn(r, "clone").mockImplementation(() => { throw new Error("no clone"); }); return r; }) } as unknown as Window & typeof globalThis;
    watchFetchForCreditsExhausted(API, win);
    const res = await win.fetch(`${API}/api/v1/ai/x`);
    expect(res.status).toBe(402);
  });
});

describe("isCreditsExhaustedMessage", () => {
  it("recognises only the server's own sentence, so a surface can stay quiet when the shared toast is up", () => {
    expect(isCreditsExhaustedMessage("Your workspace has used all of its AI credits. An owner or admin can add credits in Settings > Usage and credits.")).toBe(true);
    expect(isCreditsExhaustedMessage("Generation failed")).toBe(false);
    expect(isCreditsExhaustedMessage("The model budget for today is used up")).toBe(false);
    expect(isCreditsExhaustedMessage(undefined)).toBe(false);
    expect(isCreditsExhaustedMessage(null)).toBe(false);
  });
});
