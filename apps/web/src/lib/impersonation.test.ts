import { describe, expect, it, vi } from "vitest";
import { bootstrapImpersonation, clearToken, formatCountdown, readToken, secondsLeft, shouldAttachToken, storeToken, tokenFromHash, wrapFetch } from "./impersonation";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };

describe("tokenFromHash", () => {
  it("reads the token from the fragment, alone or next to other values", () => {
    expect(tokenFromHash(`#impersonate=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(`#x=1&impersonate=${TOKEN}`)).toBe(TOKEN);
  });
  it("ignores anything that does not look like a token", () => {
    for (const h of ["", "#", "#impersonate=", "#impersonate=short", `#impersonate=${TOKEN}<script>`, `#other=${TOKEN}`, "#impersonate=" + "a".repeat(200)]) expect(tokenFromHash(h), h).toBeNull();
  });
});

describe("storage", () => {
  it("keeps, reads and clears the token, and refuses a stored value that is not a token", () => {
    const s = memory();
    expect(readToken(s)).toBeNull();
    storeToken(TOKEN, s); expect(readToken(s)).toBe(TOKEN);
    s.setItem("gp_impersonation_token", "tampered value!"); expect(readToken(s)).toBeNull();
    storeToken(TOKEN, s); clearToken(s); expect(readToken(s)).toBeNull();
  });
  it("does not fail without storage", () => {
    expect(readToken(null)).toBeNull();
    expect(() => { storeToken(TOKEN, null); clearToken(null); }).not.toThrow();
  });
});

describe("shouldAttachToken: only our own API", () => {
  it("attaches to relative /api/v1 calls and to the configured API address", () => {
    expect(shouldAttachToken("/api/v1/me", "")).toBe(true);
    expect(shouldAttachToken("https://backend.plutomis.com/api/v1/me", "https://backend.plutomis.com")).toBe(true);
    expect(shouldAttachToken("https://backend.plutomis.com/api/v1/me", "https://backend.plutomis.com/")).toBe(true);
  });
  it("understands the page's own address when the API is on the same address (a Request object always has an absolute URL)", () => {
    expect(shouldAttachToken("https://app.plutomis.com/api/v1/me", "", "https://app.plutomis.com")).toBe(true);
    expect(shouldAttachToken("https://app.plutomis.com.evil.example/api/v1/me", "", "https://app.plutomis.com")).toBe(false);
    expect(shouldAttachToken("https://app.plutomis.com/other", "", "https://app.plutomis.com")).toBe(false);
  });
  it("never attaches it anywhere else: other sites, look-alike hosts, other paths, Better Auth", () => {
    for (const [u, base] of [["https://evil.example/api/v1/me", "https://backend.plutomis.com"], ["https://backend.plutomis.com.evil.example/api/v1/me", "https://backend.plutomis.com"],
      ["https://evil.example/api/v1/me", ""], ["/api/auth/get-session", ""], ["/static/app.js", ""], ["https://backend.plutomis.com/other", "https://backend.plutomis.com"], ["//evil.example/api/v1/me", ""]]) {
      expect(shouldAttachToken(u, base), `${u} (${base})`).toBe(false);
    }
  });
});

describe("wrapFetch", () => {
  it("adds the header to our API calls, keeps the other headers and the body, and works with a Request object", async () => {
    const original = vi.fn(async () => new Response("{}"));
    const f = wrapFetch(original as any, TOKEN, "", "http://localhost");
    await f("/api/v1/leads", { method: "POST", headers: { "content-type": "application/json", "x-workspace-id": "w1" }, body: "{}" });
    const [, init] = original.mock.calls[0] as any;
    const h = new Headers(init.headers);
    expect(h.get("x-impersonation-token")).toBe(TOKEN);
    expect(h.get("x-workspace-id")).toBe("w1"); expect(h.get("content-type")).toBe("application/json");
    expect(init.method).toBe("POST"); expect(init.body).toBe("{}");
    await f(new Request("http://localhost/api/v1/x", { headers: { "x-workspace-id": "w2" } }));
    expect(new Headers((original.mock.calls[1] as any)[1].headers).get("x-workspace-id")).toBe("w2");
  });
  it("leaves every other request exactly as it was", async () => {
    const original = vi.fn(async () => new Response("{}"));
    const f = wrapFetch(original as any, TOKEN, "https://backend.plutomis.com", "http://localhost");
    await f("https://cdn.example/lib.js", { headers: { a: "b" } });
    expect(original).toHaveBeenCalledWith("https://cdn.example/lib.js", { headers: { a: "b" } });
  });
});

describe("bootstrapImpersonation", () => {
  const win = (hash: string) => ({ location: { hash, pathname: "/campaigns", search: "?tab=1" }, history: { replaceState: vi.fn() }, fetch: vi.fn(async () => new Response("{}")) as any });
  it("takes the token from the URL, keeps it for the tab, removes it from the address bar, and starts attaching it", async () => {
    const w = win(`#impersonate=${TOKEN}`), s = memory();
    expect(bootstrapImpersonation(w, "", s)).toBe(TOKEN);
    expect(readToken(s)).toBe(TOKEN);
    expect(w.history.replaceState).toHaveBeenCalledWith(null, "", "/campaigns?tab=1");
    const original = vi.fn(async () => new Response("{}")); w.fetch = original as any;
    bootstrapImpersonation(win(`#impersonate=${TOKEN}`), "", memory());
    expect(typeof w.fetch).toBe("function");
  });
  it("after a reload, uses the token this tab already holds", () => {
    const s = memory(); storeToken(TOKEN, s);
    const w = win("");
    expect(bootstrapImpersonation(w, "", s)).toBe(TOKEN);
    expect(w.history.replaceState).not.toHaveBeenCalled();
  });
  it("an ordinary visit is untouched: no token, fetch not replaced", () => {
    const w = win(""), before = w.fetch;
    expect(bootstrapImpersonation(w, "", memory())).toBeNull();
    expect(w.fetch).toBe(before);
  });
});

describe("the countdown", () => {
  it("counts whole seconds, never below zero", () => {
    const now = Date.parse("2026-11-01T12:00:00Z");
    expect(secondsLeft("2026-11-01T12:30:05Z", now)).toBe(1805);
    expect(secondsLeft("2026-11-01T11:59:00Z", now)).toBe(0);
  });
  it("formats minutes and hours", () => {
    expect(formatCountdown(65)).toBe("1:05"); expect(formatCountdown(1805)).toBe("30:05"); expect(formatCountdown(3723)).toBe("1:02:03"); expect(formatCountdown(0)).toBe("0:00"); expect(formatCountdown(-5)).toBe("0:00");
  });
});
