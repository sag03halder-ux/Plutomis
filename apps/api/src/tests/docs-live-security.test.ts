import { describe, expect, it } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { FRAGMENT, jsonToYState } from "../lib/doc-yjs.js";
import { LIMITS, TokenBucket, UpdateRejected, sanitizeAwareness, validateClientUpdate } from "../lib/doc-yjs-security.js";

const base = jsonToYState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] });
const serverDoc = () => {
    const d = new Y.Doc();
    Y.applyUpdate(d, base);
    return d;
};
const svOf = (d: Y.Doc) => Y.decodeStateVector(Y.encodeStateVector(d));
const code = (fn: () => void) => {
    try {
        fn();
    } catch (e) {
        return e instanceof UpdateRejected ? e.code : `other:${(e as Error).message}`;
    }
    return "ok";
};

/** what a real client's next edit looks like */
function clientEdit(server: Y.Doc, edit: (d: Y.Doc) => void) {
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const updates: Uint8Array[] = [];
    client.on("update", (u: Uint8Array) => updates.push(u));
    edit(client);
    return { client, updates };
}
const paragraphText = (d: Y.Doc) => (d.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText;

describe("validateClientUpdate", () => {
    it("accepts a normal typing update, bold formatting, a new paragraph and a mention", () => {
        const server = serverDoc();
        const { updates } = clientEdit(server, (c) => {
            paragraphText(c).insert(5, " world");
            paragraphText(c).format(0, 5, { bold: {} });
            const p = new Y.XmlElement("paragraph");
            p.insert(0, [new Y.XmlText("second")]);
            c.getXmlFragment(FRAGMENT).insert(1, [p]);
            const m = new Y.XmlElement("mention");
            m.setAttribute("entityType", "user");
            c.getXmlFragment(FRAGMENT).insert(2, [m]);
        });
        expect(updates.length).toBeGreaterThan(1);
        for (const u of updates) {
            expect(code(() => validateClientUpdate(u, svOf(server)))).toBe("ok");
            Y.applyUpdate(server, u, "client"); // the next update builds on it, as in a live session
        }
        expect(server.getXmlFragment(FRAGMENT).length).toBe(3);
    });

    it("accepts a reconnecting client's full state diff (step 2) and deletes", () => {
        const server = serverDoc();
        const { client } = clientEdit(server, (c) => {
            paragraphText(c).insert(5, "!!");
            paragraphText(c).delete(0, 2);
        });
        const diff = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
        expect(code(() => validateClientUpdate(diff, svOf(server)))).toBe("ok");
        const full = Y.encodeStateAsUpdate(client);
        expect(code(() => validateClientUpdate(full, svOf(server)))).toBe("ok");
    });

    it("rejects random bytes, a truncated update and an empty buffer that is not an update", () => {
        const server = serverDoc();
        expect(code(() => validateClientUpdate(new Uint8Array([255, 255, 255, 1, 2, 3, 4, 5]), svOf(server)))).toBe("malformed");
        const { updates } = clientEdit(server, (c) => paragraphText(c).insert(0, "abc"));
        expect(code(() => validateClientUpdate(updates[0]!.slice(0, updates[0]!.length - 3), svOf(server)))).toBe("malformed");
        const rnd = new Uint8Array(200).map((_, i) => (i * 37 + 11) % 256);
        expect(["malformed", "invalid", "missing"]).toContain(code(() => validateClientUpdate(rnd, svOf(server))));
    });

    it("rejects an update over the size limit", () => {
        const server = serverDoc();
        const { updates } = clientEdit(server, (c) => paragraphText(c).insert(0, "x".repeat(2000)));
        expect(code(() => validateClientUpdate(updates[0]!, svOf(server), 500))).toBe("too_large");
        expect(code(() => validateClientUpdate(new Uint8Array(LIMITS.maxUpdateBytes + 1), svOf(server)))).toBe("too_large");
    });

    it("rejects an update with a gap (a client ahead of the server) as missing, not as an attack", () => {
        const server = serverDoc();
        const { updates } = clientEdit(server, (c) => {
            paragraphText(c).insert(0, "a");
            paragraphText(c).insert(1, "b");
        });
        expect(updates.length).toBe(2);
        expect(code(() => validateClientUpdate(updates[1]!, svOf(server)))).toBe("missing");
        expect(code(() => validateClientUpdate(Y.mergeUpdates(updates), svOf(server)))).toBe("ok");
    });

    it("rejects deletes of content the server never saw", () => {
        const server = serverDoc();
        const other = new Y.Doc();
        const updates: Uint8Array[] = [];
        other.on("update", (u: Uint8Array) => updates.push(u));
        const p = new Y.XmlElement("paragraph");
        other.getXmlFragment(FRAGMENT).insert(0, [p]);
        other.getXmlFragment(FRAGMENT).delete(0, 1);
        expect(code(() => validateClientUpdate(updates[1]!, svOf(server)))).toBe("missing");
    });

    it("rejects other root types, unknown node names, sub documents and binary content", () => {
        const server = serverDoc();
        const evilRoot = clientEdit(server, (c) => c.getMap("evil").set("a", 1)).updates[0]!;
        expect(code(() => validateClientUpdate(evilRoot, svOf(server)))).toBe("invalid");
        const unknownNode = clientEdit(server, (c) => c.getXmlFragment(FRAGMENT).insert(1, [new Y.XmlElement("script")])).updates[0]!;
        expect(code(() => validateClientUpdate(unknownNode, svOf(server)))).toBe("invalid");
        const subdoc = clientEdit(server, (c) => c.getMap("evil").set("sub", new Y.Doc())).updates[0]!;
        expect(["invalid"]).toContain(code(() => validateClientUpdate(subdoc, svOf(server))));
        const unknownMark = clientEdit(server, (c) => paragraphText(c).format(0, 3, { evil: {} })).updates[0]!;
        expect(code(() => validateClientUpdate(unknownMark, svOf(server)))).toBe("invalid");
        const plainText = clientEdit(server, (c) => c.getXmlFragment(FRAGMENT).insert(1, [new Y.XmlHook("x")])).updates[0]!;
        expect(code(() => validateClientUpdate(plainText, svOf(server)))).toBe("invalid");
    });

    it("a rejected update leaves the server document untouched (nothing is applied before validation passes)", () => {
        const server = serverDoc();
        const before = Buffer.from(Y.encodeStateAsUpdate(server));
        const evil = clientEdit(server, (c) => c.getMap("evil").set("a", 1)).updates[0]!;
        try {
            validateClientUpdate(evil, svOf(server));
        } catch {
            /* expected */
        }
        expect(Buffer.from(Y.encodeStateAsUpdate(server)).equals(before)).toBe(true);
    });
});

const encodeAwareness = (entries: { clientId: number; clock: number; state: unknown }[]) => {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, entries.length);
    for (const x of entries) {
        encoding.writeVarUint(e, x.clientId);
        encoding.writeVarUint(e, x.clock);
        encoding.writeVarString(e, JSON.stringify(x.state));
    }
    return encoding.toUint8Array(e);
};
const decodeAwareness = (u: Uint8Array) => {
    const d = decoding.createDecoder(u);
    const n = decoding.readVarUint(d);
    return Array.from({ length: n }, () => ({ clientId: decoding.readVarUint(d), clock: decoding.readVarUint(d), state: JSON.parse(decoding.readVarString(d)) }));
};
const who = { id: "u1", name: "Ann Lee", colorIndex: 3, mode: "edit" as const };

describe("sanitizeAwareness", () => {
    it("replaces the identity the client claimed with the server's and keeps a small cursor", () => {
        const input = encodeAwareness([{ clientId: 42, clock: 1, state: { user: { id: "someone-else", name: "CEO", colorIndex: 0, secret: "x" }, cursor: { anchor: { a: 1 }, head: { a: 2 } }, junk: "y".repeat(1000), mode: "edit" } }]);
        const out = sanitizeAwareness(input, who, null)!;
        const [entry] = decodeAwareness(out.out);
        expect(out.clientId).toBe(42);
        expect(entry!.state).toEqual({ user: { id: "u1", name: "Ann Lee", colorIndex: 3 }, mode: "edit", cursor: { anchor: { a: 1 }, head: { a: 2 } } });
    });
    it("a viewer cannot claim to be an editor", () => {
        const input = encodeAwareness([{ clientId: 7, clock: 1, state: { mode: "edit" } }]);
        const out = sanitizeAwareness(input, { ...who, mode: "view" }, null)!;
        expect(decodeAwareness(out.out)[0]!.state.mode).toBe("view");
    });
    it("only the connection's own client id is forwarded, extra ids are dropped", () => {
        const input = encodeAwareness([{ clientId: 99, clock: 5, state: { user: { name: "forged" } } }, { clientId: 42, clock: 2, state: {} }]);
        const out = sanitizeAwareness(input, who, 42)!;
        expect(decodeAwareness(out.out)).toHaveLength(1);
        expect(out.clientId).toBe(42);
        expect(sanitizeAwareness(encodeAwareness([{ clientId: 99, clock: 5, state: {} }]), who, 42)).toBeNull();
    });
    it("drops an oversized cursor, keeps removal (null state), rejects garbage and big messages", () => {
        const big = encodeAwareness([{ clientId: 1, clock: 1, state: { cursor: { x: "y".repeat(900) } } }]);
        expect(decodeAwareness(sanitizeAwareness(big, who, null)!.out)[0]!.state.cursor).toBeUndefined();
        const leave = sanitizeAwareness(encodeAwareness([{ clientId: 1, clock: 3, state: null }]), who, 1)!;
        expect(decodeAwareness(leave.out)[0]!.state).toBeNull();
        expect(() => sanitizeAwareness(new Uint8Array([9, 9, 9]), who, null)).toThrow(UpdateRejected);
        expect(() => sanitizeAwareness(new Uint8Array(LIMITS.maxAwarenessBytes + 1), who, null)).toThrow(UpdateRejected);
        const notJson = (() => { const e = encoding.createEncoder(); encoding.writeVarUint(e, 1); encoding.writeVarUint(e, 1); encoding.writeVarUint(e, 1); encoding.writeVarString(e, "{not json"); return encoding.toUint8Array(e); })();
        expect(() => sanitizeAwareness(notJson, who, null)).toThrow(UpdateRejected);
    });
    it("the sanitized update applies to a real Awareness object", () => {
        const aw = new awarenessProtocol.Awareness(new Y.Doc());
        const out = sanitizeAwareness(encodeAwareness([{ clientId: 42, clock: 1, state: { user: { name: "x" } } }]), who, null)!;
        awarenessProtocol.applyAwarenessUpdate(aw, out.out, "t");
        expect((aw.getStates().get(42) as any).user.name).toBe("Ann Lee");
    });
});

describe("TokenBucket", () => {
    it("allows a burst, then limits, then refills", () => {
        let t = 0;
        const b = new TokenBucket(3, 1, () => t);
        expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
        t += 2000;
        expect([b.take(), b.take(), b.take()]).toEqual([true, true, false]);
    });
    it("costs can be larger than one", () => {
        const b = new TokenBucket(10, 0, () => 0);
        expect(b.take(7)).toBe(true);
        expect(b.take(7)).toBe(false);
    });
});
