import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, createApi } from "../src/core/api.js";

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const r = await handler(url, init);
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}

describe("api client", () => {
  it("sends the device token as a bearer header, never cookies, and never caches", async () => {
    const f = fakeFetch(() => ({ status: 200, body: { success: true, meetings: [] } }));
    const api = createApi({ origin: "https://api.example.com/", getToken: async () => "gpmn_secret", fetchImpl: f });
    await api.meetings();
    assert.equal(f.calls[0].url, "https://api.example.com/api/v1/meeting-notes/device/meetings");
    assert.equal(f.calls[0].init.headers.authorization, "Bearer gpmn_secret");
    assert.equal(f.calls[0].init.credentials, "omit");
    assert.equal(f.calls[0].init.cache, "no-store");
  });
  it("uploads a chunk as raw bytes with its checksum, channel and offsets in the URL", async () => {
    const f = fakeFetch(() => ({ status: 200, body: { success: true, duplicate: false } }));
    const api = createApi({ origin: "https://api.example.com", getToken: async () => "t", fetchImpl: f });
    const blob = new Blob([new Uint8Array(10)]);
    await api.putChunk("sess 1", { index: 3, channel: "you", blob, sha256: "abc", startMs: 900000.4, durationMs: 300000 });
    const c = f.calls[0];
    assert.equal(c.init.method, "PUT");
    assert.equal(c.url, "https://api.example.com/api/v1/meeting-notes/device/sessions/sess%201/chunks/3?channel=you&start_ms=900000&duration_ms=300000");
    assert.equal(c.init.headers["x-chunk-sha256"], "abc");
    assert.equal(c.init.headers["content-type"], "audio/webm");
    assert.equal(c.init.body, blob);
  });
  it("turns an error body into an ApiError with the code, message and extras (402 numbers, 422 window)", async () => {
    const f = fakeFetch(() => ({ status: 402, body: { success: false, error: { code: "minutes_cap_reached", message: "used up" }, used_minutes: 601, cap_minutes: 600 } }));
    const api = createApi({ origin: "https://api.example.com", getToken: async () => "t", fetchImpl: f });
    await assert.rejects(api.createSession({}), (e) => e instanceof ApiError && e.status === 402 && e.code === "minutes_cap_reached" && e.extra.cap_minutes === 600 && e.retryable === false);
  });
  it("a network failure is a retryable ApiError with status 0", async () => {
    const api = createApi({ origin: "https://api.example.com", getToken: async () => "t", fetchImpl: async () => { throw new TypeError("fetch failed"); } });
    await assert.rejects(api.me(), (e) => e.status === 0 && e.code === "network" && e.retryable === true);
  });
  it("5xx and 429 are retryable, other 4xx are not", () => {
    for (const [s, r] of [[500, true], [503, true], [429, true], [408, true], [400, false], [401, false], [404, false], [409, false], [422, false]]) assert.equal(new ApiError(s, "x", "y").retryable, r, String(s));
  });
  it("pairing sends the code and a label, with no token", async () => {
    const f = fakeFetch(() => ({ status: 200, body: { success: true, device_token: "gpmn_x" } }));
    const api = createApi({ origin: "https://api.example.com", getToken: async () => null, fetchImpl: f });
    await api.exchange("ABCD-EFGH", "Chrome on Linux");
    assert.equal(f.calls[0].init.headers.authorization, undefined);
    assert.deepEqual(JSON.parse(f.calls[0].init.body), { code: "ABCD-EFGH", device_label: "Chrome on Linux" });
  });
});
