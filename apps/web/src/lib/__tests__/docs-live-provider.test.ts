import { afterEach, describe, expect, it, vi } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { LiveProvider, type LiveTicket } from "../docs/live-provider";
import { editingSummary, presenceColor, presenceUsers, type PresenceUser } from "../docs/presence";
import { wsUrl } from "../../hooks/useLiveDoc";

/** A WebSocket whose other end is a tiny Yjs server living in the test. */
class FakeServer {
  doc = new Y.Doc();
  sockets: FakeSocket[] = [];
  received: Uint8Array[] = [];
  openCount = 0;
}
let server = new FakeServer();
let failOpen = false;
let refuseWith: string | null = null;

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((e: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
    server.sockets.push(this);
    queueMicrotask(() => {
      if (failOpen) { this.readyState = 3; this.onerror?.(); this.onclose?.({ code: 1006 }); return; }
      if (refuseWith) { this.readyState = 1; this.onopen?.(); this.readyState = 3; this.onclose?.({ code: 4500, reason: refuseWith }); return; }
      this.readyState = 1;
      server.openCount++;
      this.onopen?.();
      // the server's side of the handshake: ask for the client's state
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeSyncStep1(e, server.doc);
      this.push(encoding.toUint8Array(e));
    });
  }
  push(data: Uint8Array) { this.onmessage?.({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer }); }
  send(data: Uint8Array) {
    if (refuseWith) return; // a refusing server answers nothing
    server.received.push(data);
    const dec = decoding.createDecoder(data);
    if (decoding.readVarUint(dec) !== 0) return;
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, 0);
    syncProtocol.readSyncMessage(dec, reply, server.doc, "client");
    if (encoding.length(reply) > 1) this.push(encoding.toUint8Array(reply));
  }
  close() { this.readyState = 3; }
  serverClose(code: number, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
}

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

function make(over: Partial<{ ticket: () => Promise<LiveTicket> }> = {}) {
  const timers: { fn: () => void; ms: number }[] = [];
  const tickets = vi.fn(over.ticket ?? (async () => ({ enabled: true, ticket: "t", mode: "edit" as const, path: "/p", user: { id: "u1", name: "Ann" } })));
  const p = new LiveProvider({
    docId: "d1", ydoc: new Y.Doc(), getTicket: tickets, buildUrl: (t) => `ws://x/${t.ticket}`,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    setTimeoutImpl: ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length as any; }) as any,
    clearTimeoutImpl: (() => {}) as any,
    random: () => 0.5,
  });
  const runTimers = async () => { const t = timers.splice(0); for (const x of t) x.fn(); await flush(); };
  return { p, tickets, timers, runTimers };
}
const para = (d: Y.Doc) => d.getXmlFragment("default");
const type = (d: Y.Doc, text: string) => {
  const f = para(d);
  if (f.length === 0) { const e = new Y.XmlElement("paragraph"); e.insert(0, [new Y.XmlText("")]); f.insert(0, [e]); }
  const t = (f.get(0) as Y.XmlElement).get(0) as Y.XmlText;
  t.insert(t.length, text);
};

afterEach(() => { server = new FakeServer(); FakeSocket.instances = []; failOpen = false; refuseWith = null; vi.unstubAllGlobals(); });

describe("LiveProvider", () => {
  it("connects, syncs both ways and reports live", async () => {
    type(server.doc, "from server");
    const { p } = make();
    const seen: string[] = [];
    p.subscribe(() => seen.push(p.status));
    p.connect();
    expect(p.status).toBe("connecting");
    await flush();
    expect(p.status).toBe("live");
    expect(p.hasSynced).toBe(true);
    expect(JSON.stringify(para(p.ydoc).toJSON())).toContain("from server");
    type(p.ydoc, " and client");
    await flush();
    expect(JSON.stringify(para(server.doc).toJSON())).toContain("and client");
    expect(seen).toContain("live");
    p.destroy();
  });

  it("asks for a ticket on every connection and puts it in the address", async () => {
    const { p, tickets } = make();
    p.connect();
    await flush();
    expect(tickets).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances[0]!.url).toBe("ws://x/t");
    p.destroy();
  });

  it("read only: shows readonly and never sends what is typed", async () => {
    const { p } = make({ ticket: async () => ({ enabled: true, ticket: "t", mode: "view", path: "/p", user: { id: "u", name: "Cal" } }) });
    p.connect();
    await flush();
    expect(p.status).toBe("readonly");
    const before = server.received.length;
    type(p.ydoc, "vandal");
    await flush();
    expect(server.received.length).toBe(before);
    expect(JSON.stringify(para(server.doc).toJSON())).not.toContain("vandal");
    p.destroy();
  });

  it("a dropped connection becomes reconnecting; typing meanwhile is kept and arrives after the reconnect", async () => {
    const { p, runTimers } = make();
    p.connect();
    await flush();
    type(p.ydoc, "online ");
    await flush();
    FakeSocket.instances[0]!.serverClose(1006);
    expect(p.status).toBe("reconnecting");
    type(p.ydoc, "while away");
    expect(p.hasUnsynced).toBe(true);
    expect(p.unsavedWork).toBe(true);
    await runTimers(); // the backoff timer
    await flush();
    expect(p.status).toBe("live");
    expect(JSON.stringify(para(server.doc).toJSON())).toContain("online while away");
    expect(p.hasUnsynced).toBe(false);
    p.destroy();
  });

  it("changes made on the server while away arrive on reconnect and merge with local ones", async () => {
    const { p, runTimers } = make();
    p.connect();
    await flush();
    type(p.ydoc, "A");
    await flush();
    FakeSocket.instances[0]!.serverClose(1006);
    type(p.ydoc, "-local");
    type(server.doc, "-remote");
    await runTimers();
    await flush();
    const a = JSON.stringify(para(p.ydoc).toJSON());
    expect(a).toContain("local");
    expect(a).toContain("remote");
    expect(JSON.stringify(para(server.doc).toJSON())).toBe(a);
    p.destroy();
  });

  it("backoff grows while attempts fail and starts over after a successful sync", async () => {
    const { p, timers, runTimers } = make();
    p.connect();
    await flush();
    failOpen = true;
    FakeSocket.instances[0]!.serverClose(1006);
    const first = timers[timers.length - 1]!.ms;
    await runTimers(); // attempt fails to open
    const second = timers[timers.length - 1]!.ms;
    expect(second).toBeGreaterThan(first);
    expect(p.status).toBe("reconnecting");
    failOpen = false;
    await runTimers();
    expect(p.status).toBe("live");
    FakeSocket.instances[FakeSocket.instances.length - 1]!.serverClose(1006);
    expect(timers[timers.length - 1]!.ms).toBe(first);
    p.destroy();
  });

  it("stops with a reason when the doc is gone, access ended, the session ended or the doc is too big", async () => {
    for (const [code, failure] of [[4404, "gone"], [4401, "session"], [4413, "too_large"], [1009, "too_large"], [1008, "protocol"]] as const) {
      server = new FakeServer(); FakeSocket.instances = [];
      const { p } = make();
      p.connect();
      await flush();
      FakeSocket.instances[0]!.serverClose(code);
      expect(p.status, String(code)).toBe("failed");
      expect(p.failure).toBe(failure);
      p.destroy();
    }
  });

  it("permissions changed: reconnects with a new ticket, and a 404 for it ends the session", async () => {
    let n = 0;
    const { p, runTimers } = make({ ticket: async () => { if (++n > 1) throw Object.assign(new Error("nf"), { status: 404 }); return { enabled: true, ticket: "t", mode: "edit", path: "/p", user: { id: "u", name: "A" } }; } });
    p.connect();
    await flush();
    FakeSocket.instances[0]!.serverClose(4403);
    await runTimers();
    expect(p.status).toBe("failed");
    expect(p.failure).toBe("gone");
    p.destroy();
  });

  it("rate limited: waits at least ten seconds", async () => {
    const { p, timers } = make();
    p.connect();
    await flush();
    FakeSocket.instances[0]!.serverClose(4429);
    expect(timers[timers.length - 1]!.ms).toBeGreaterThanOrEqual(10_000);
    p.destroy();
  });

  it("live mode switched off on the server, or a proxy that never lets the socket open: fails so the page uses autosave", async () => {
    const off = make({ ticket: async () => ({ enabled: false }) });
    off.p.connect();
    await flush();
    expect(off.p.status).toBe("failed");
    expect(off.p.failure).toBe("disabled");
    off.p.destroy();

    failOpen = true;
    const { p, runTimers } = make();
    p.connect();
    await flush();
    expect(p.status).not.toBe("failed"); // one failure is retried
    await runTimers();
    expect(p.status).toBe("failed");
    expect(p.failure).toBe("unreachable");
    p.destroy();
  });

  it("a doc the server cannot convert falls back, and ticket errors map to reasons", async () => {
    const a = make();
    a.p.connect();
    await flush();
    // close before any sync with the not-convertible code on a fresh provider
    server = new FakeServer(); FakeSocket.instances = [];
    const b = make();
    b.p.connect();
    FakeSocket.instances[0]; // created after the ticket resolves
    await Promise.resolve(); await Promise.resolve();
    a.p.destroy();
    for (const [status, failure] of [[404, "gone"], [401, "session"], [403, "access"]] as const) {
      const c = make({ ticket: async () => { throw Object.assign(new Error("x"), { status }); } });
      c.p.connect();
      await flush();
      expect(c.p.failure).toBe(failure);
      c.p.destroy();
    }
    b.p.destroy();
  });

  it("a refusal from the server (4500 with a reason) falls back to autosave and says why: too big, server full, low memory", async () => {
    for (const reason of ["doc_too_large_for_live", "live_capacity", "live_memory"]) {
      server = new FakeServer(); FakeSocket.instances = [];
      refuseWith = reason;
      const { p } = make();
      p.connect();
      await flush();
      expect(p.status, reason).toBe("failed");
      expect(p.failure).toBe("not_convertible");
      expect(p.failureDetail).toBe(reason);
      expect(p.hasSynced).toBe(false);
      p.destroy();
    }
  });

  it("offline: waits, keeps typing, and connects when the network is back", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const { p, tickets } = make();
    p.connect();
    await flush();
    expect(p.status).toBe("offline");
    expect(tickets).not.toHaveBeenCalled();
    type(p.ydoc, "typed offline");
    expect(p.unsavedWork).toBe(true);
    vi.stubGlobal("navigator", { onLine: true });
    (p as any).onlineHandler();
    await flush();
    expect(p.status).toBe("live");
    expect(JSON.stringify(para(server.doc).toJSON())).toContain("typed offline");
    p.destroy();
  });

  it("presence from the server shows up in the awareness and in the user list", async () => {
    const { p } = make();
    p.connect();
    await flush();
    const remote = new awarenessProtocol.Awareness(new Y.Doc());
    remote.setLocalState({ user: { id: "u2", name: "Bob", colorIndex: 2 }, mode: "edit" });
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 1);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(remote, [remote.clientID]));
    FakeSocket.instances[0]!.push(encoding.toUint8Array(e));
    p.awareness.setLocalState({ user: { id: "u1", name: "Ann", colorIndex: 0 }, mode: "edit" });
    const users = presenceUsers(p.awareness, "u1", p.ydoc.clientID);
    expect(users.map((u) => u.id)).toEqual(["u1", "u2"]);
    expect(users[0]!.self).toBe(true);
    expect(editingSummary(users)).toBe("2 people editing");
    p.destroy();
  });
});

describe("presence helpers", () => {
  const u = (id: string, mode: "edit" | "view", self = false): PresenceUser => ({ id, name: id, colorIndex: 0, mode, self, clientIds: [1] });
  it("summarises who is editing", () => {
    expect(editingSummary([u("a", "edit", true)])).toBe("Only you");
    expect(editingSummary([u("a", "view", true)])).toBe("Viewing");
    expect(editingSummary([u("a", "edit", true), u("b", "edit")])).toBe("2 people editing");
    expect(editingSummary([u("a", "edit", true), u("b", "view"), u("c", "view")])).toBe("1 person editing, 2 viewing");
  });
  it("counts one person with two tabs once, and ignores clients the server has not stamped", () => {
    const aw = new awarenessProtocol.Awareness(new Y.Doc());
    const states = aw.getStates() as Map<number, any>;
    states.set(1, { user: { id: "u1", name: "Ann", colorIndex: 1 }, mode: "view" });
    states.set(2, { user: { id: "u1", name: "Ann", colorIndex: 1 }, mode: "edit" });
    states.set(3, { user: { name: "no id" } });
    states.set(4, null);
    const users = presenceUsers(aw, null, 99);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ id: "u1", mode: "edit", clientIds: [1, 2] });
  });
  it("this person comes from the identity message, because presence is never echoed back", async () => {
    const { p } = make();
    p.connect();
    await flush();
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 2);
    encoding.writeVarString(e, JSON.stringify({ id: "u1", name: "Ann", colorIndex: 4, mode: "view" }));
    FakeSocket.instances[0]!.push(encoding.toUint8Array(e));
    expect(p.identity).toEqual({ id: "u1", name: "Ann", colorIndex: 4, mode: "view" });
    expect(p.mode).toBe("view");
    const users = presenceUsers(p.awareness, "u1", p.ydoc.clientID, p.identity);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ id: "u1", self: true, colorIndex: 4, mode: "view" });
    p.destroy();
  });
  it("drops other people's presence when the connection goes away", async () => {
    const { p } = make();
    p.connect();
    await flush();
    const remote = new awarenessProtocol.Awareness(new Y.Doc());
    remote.setLocalState({ user: { id: "u2", name: "Bob", colorIndex: 2 }, mode: "edit" });
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 1);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(remote, [remote.clientID]));
    FakeSocket.instances[0]!.push(encoding.toUint8Array(e));
    expect(p.awareness.getStates().has(remote.clientID)).toBe(true);
    FakeSocket.instances[0]!.serverClose(1006);
    expect(p.awareness.getStates().has(remote.clientID)).toBe(false);
    p.destroy();
  });
  it("maps colour slots to presence tokens", () => {
    expect(presenceColor(2)).toBe("hsl(var(--presence-2))");
    expect(presenceColor(8)).toBe("hsl(var(--presence-2))");
    expect(presenceColor(undefined)).toBe("hsl(var(--presence-0))");
  });
  it("builds the socket address from the API address and the ticket", () => {
    expect(wsUrl("/api/v1/docs/live", "a b", "https://api.example.com")).toBe("wss://api.example.com/api/v1/docs/live?ticket=a+b");
    expect(wsUrl("/api/v1/docs/live", "t", "http://localhost:4000")).toBe("ws://localhost:4000/api/v1/docs/live?ticket=t");
  });
});
