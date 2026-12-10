import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CallTracker } from "../src/core/call-tracker.js";
import { bannerHealth, BannerWatch } from "../src/core/banner-health.js";
import { base64ToBytes, bytesToBase64 } from "../src/core/base64.js";

const track = (over = {}) => {
  const l = {};
  return { kind: "audio", readyState: "live", enabled: true, addEventListener: (t, fn) => (l[t] ??= []).push(fn), end() { this.readyState = "ended"; (l.ended ?? []).forEach((f) => f()); }, ...over };
};

describe("call tracker", () => {
  it("a call has started once a remote audio track is live; a video track and a duplicate are ignored", () => {
    let now = 1000;
    const changes = [];
    const t = new CallTracker({ now: () => now, onChange: (s) => changes.push(s) });
    assert.equal(t.snapshot().call_started, false);
    t.addRemote(track({ kind: "video" }));
    assert.equal(t.snapshot().remote_total, 0);
    const a = track();
    t.addRemote(a, "pc1");
    t.addRemote(a, "pc1");
    assert.deepEqual([t.snapshot().call_started, t.snapshot().remote_live, t.snapshot().remote_total], [true, 1, 1]);
    assert.ok(changes.length >= 1);
  });
  it("remembers since when no remote audio is live, and forgets it when audio returns", () => {
    let now = 1000;
    const t = new CallTracker({ now: () => now });
    const a = track();
    t.addRemote(a, "pc1");
    assert.equal(t.snapshot().ended_since, null);
    now = 5000;
    a.end();
    assert.equal(t.snapshot().ended_since, 5000);
    now = 9000;
    assert.equal(t.snapshot().ended_since, 5000, "the moment it ended, not the moment it was asked");
    t.addRemote(track(), "pc1");
    assert.equal(t.snapshot().ended_since, null);
  });
  it("no ended_since before there was ever a remote track (the lobby)", () => {
    const t = new CallTracker({ now: () => 1 });
    assert.equal(t.snapshot().ended_since, null);
    assert.equal(t.snapshot().ever_remote, false);
  });
  it("a closed peer connection takes its tracks with it even if the browser keeps them live", () => {
    const t = new CallTracker({ now: () => 7 });
    t.addRemote(track(), "pc1");
    t.addRemote(track(), "pc2");
    t.pcClosed("pc1");
    assert.equal(t.snapshot().remote_live, 1);
    t.pcClosed("pc2");
    assert.equal(t.snapshot().remote_live, 0);
    assert.equal(t.snapshot().ended_since, 7);
  });
  it("microphones: only open, enabled tracks that are still being sent count", () => {
    const t = new CallTracker();
    const mic = track();
    t.addMic(mic);
    assert.equal(t.liveMics().length, 1);
    mic.enabled = false; // muted in Meet
    assert.equal(t.liveMics().length, 0);
    mic.enabled = true;
    t.senderTrack(mic, false); // the page stopped sending it
    assert.equal(t.liveMics().length, 0);
    t.senderTrack(mic, true);
    assert.equal(t.liveMics().length, 1);
    t.senderTrack(track(), false); // a track it never opened is ignored
    mic.end();
    assert.equal(t.liveMics().length, 0);
  });
});

describe("banner health", () => {
  const ok = { connected: true, display: "flex", visibility: "visible", opacity: "1", hostW: 400, hostH: 40, innerW: 400, innerH: 40, innerDisplay: "flex", innerVisibility: "visible", innerOpacity: "1", left: 100, top: 10, right: 500, bottom: 50, vw: 1280, vh: 720, covered: false, hasStop: true };
  const cases = [
    ["a visible banner is fine", {}, "ok"],
    ["removed from the page", { connected: false }, "removed"],
    ["display none on the host", { display: "none" }, "display_none"],
    ["display none inside", { innerDisplay: "none" }, "display_none"],
    ["visibility hidden", { visibility: "hidden" }, "not_visible"],
    ["visibility hidden inside", { innerVisibility: "collapse" }, "not_visible"],
    ["opacity 0", { opacity: "0" }, "transparent"],
    ["opacity 0.5 inside", { innerOpacity: "0.5" }, "transparent"],
    ["shrunk to a dot", { innerW: 3, innerH: 3 }, "too_small"],
    ["zero size host", { hostW: 0, hostH: 0 }, "too_small"],
    ["moved off the screen", { left: -600, right: -200 }, "off_screen"],
    ["half off the screen", { left: 1100, right: 1500 }, "off_screen"],
    ["covered by another element", { covered: true }, "covered"],
    ["the Stop button is gone", { hasStop: false }, "no_stop_button"],
  ];
  for (const [name, over, reason] of cases) it(name, () => assert.equal(bannerHealth({ ...ok, ...over }).reason, reason));
  it("no measurement is a failure", () => assert.equal(bannerHealth(null).ok, false));
  it("the watch stops after two bad checks in a row, at once when it was removed, and forgives a single bad frame", () => {
    const w = new BannerWatch(2);
    assert.equal(w.check(ok), null);
    assert.equal(w.check({ ...ok, covered: true }), null);
    assert.equal(w.check(ok), null, "recovered");
    assert.equal(w.check({ ...ok, covered: true }), null);
    assert.equal(w.check({ ...ok, covered: true }), "covered");
    assert.equal(new BannerWatch(2).check({ ...ok, connected: false }), "removed");
  });
});

describe("base64 for chunks", () => {
  it("round-trips bytes, including a chunk bigger than the encoder's step and all byte values", () => {
    const big = new Uint8Array(200_000).map((_, i) => (i * 31) % 256);
    assert.deepEqual(base64ToBytes(bytesToBase64(big)), big);
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    assert.deepEqual(base64ToBytes(bytesToBase64(all.buffer)), all);
    assert.equal(bytesToBase64(new Uint8Array(0)), "");
  });
});
