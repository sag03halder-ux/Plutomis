import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as Y from "yjs";
import { CONVERSION_CLIENT_ID, DocConversionError, FRAGMENT, docFromYDoc, jsonToYState, normalizeDoc, replaceDocContent, yStateToJson } from "../lib/doc-yjs.js";
import { docRefs, docToMarkdown, validateDocJson } from "../lib/doc-markdown.js";

const dir = path.join(__dirname, "fixtures");
const fixture = JSON.parse(fs.readFileSync(path.join(dir, "live-doc-all-nodes.json"), "utf8"));
const normalized = JSON.parse(fs.readFileSync(path.join(dir, "live-doc-all-nodes.normalized.json"), "utf8"));

const NODE_TYPES = ["heading", "paragraph", "bulletList", "orderedList", "listItem", "taskList", "taskItem", "blockquote", "callout", "codeBlock", "horizontalRule", "table", "tableRow", "tableHeader", "tableCell", "mention", "hardBreak", "text"];
const MARK_TYPES = ["bold", "italic", "strike", "code", "link", "highlight", "underline"];

function collect(node: any, nodes: Set<string>, marks: Set<string>) {
    nodes.add(node.type);
    for (const m of node.marks ?? []) marks.add(m.type);
    for (const c of node.content ?? []) collect(c, nodes, marks);
}

describe("content_json <-> Y.Doc", () => {
    it("the fixture uses every node and mark type the editor supports", () => {
        const nodes = new Set<string>();
        const marks = new Set<string>();
        collect(fixture, nodes, marks);
        for (const t of NODE_TYPES) expect(nodes.has(t), `node ${t}`).toBe(true);
        for (const t of MARK_TYPES) expect(marks.has(t), `mark ${t}`).toBe(true);
    });

    it("normalising the fixture gives the checked in normal form (the editor parity test compares against the same file)", () => {
        expect(normalizeDoc(fixture)).toEqual(normalized);
        expect(normalizeDoc(normalized)).toEqual(normalized); // idempotent
    });

    it("converts every node type to Yjs and back without losing anything", () => {
        const state = jsonToYState(fixture);
        expect(yStateToJson(state)).toEqual(normalized);
    });

    it("the converted document still passes the content allowlist and gives the same markdown and mentions", () => {
        const back = yStateToJson(jsonToYState(fixture));
        expect(() => validateDocJson(back)).not.toThrow();
        expect(docToMarkdown(back)).toBe(docToMarkdown(fixture));
        expect(docRefs(back)).toEqual(docRefs(fixture));
    });

    it("keeps text exactly: unicode, emoji, code with newlines, empty paragraphs", () => {
        const back = yStateToJson(jsonToYState(fixture));
        const text = JSON.stringify(back);
        expect(text).toContain("Zażółć gęślą jaźń, 日本語");
        expect(text).toContain("🚀");
        expect(text).toContain("const a = 1;\\nconsole.log(a);");
        expect(back.content![back.content!.length - 1]).toEqual({ type: "paragraph" });
    });

    it("an empty doc converts", () => {
        const empty = { type: "doc", content: [{ type: "paragraph" }] };
        expect(yStateToJson(jsonToYState(empty))).toEqual(empty);
    });

    it("converting the same content twice gives identical state, so two racing conversions merge without duplicating text", () => {
        const a = jsonToYState(fixture);
        const b = jsonToYState(fixture);
        expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
        const merged = new Y.Doc();
        Y.applyUpdate(merged, a);
        Y.applyUpdate(merged, b);
        expect(docFromYDoc(merged)).toEqual(normalized);
        expect(CONVERSION_CLIENT_ID).toBe(1);
    });

    it("refuses content the schema rejects instead of changing it", () => {
        expect(() => jsonToYState({ type: "doc", content: [{ type: "script" }] })).toThrow(DocConversionError);
        expect(() => jsonToYState({ type: "doc", content: [{ type: "bulletList", content: [{ type: "paragraph" }] }] })).toThrow(DocConversionError);
        expect(() => jsonToYState("nope")).toThrow(DocConversionError);
    });

    it("reading never changes the live document", () => {
        const ydoc = new Y.Doc();
        Y.applyUpdate(ydoc, jsonToYState(fixture));
        const before = Y.encodeStateAsUpdate(ydoc);
        docFromYDoc(ydoc);
        expect(Buffer.from(Y.encodeStateAsUpdate(ydoc)).equals(Buffer.from(before))).toBe(true);
    });

    it("replaceDocContent is one transaction other clients receive, and a no-op for equal content", () => {
        const server = new Y.Doc();
        Y.applyUpdate(server, jsonToYState(fixture));
        const client = new Y.Doc();
        Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
        let updates = 0;
        server.on("update", (u: Uint8Array) => { updates++; Y.applyUpdate(client, u); });
        expect(replaceDocContent(server, fixture, "server")).toBe(false);
        expect(updates).toBe(0);
        const next = { type: "doc", content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Restored" }] }, { type: "paragraph", content: [{ type: "text", text: "Old text" }] }] };
        expect(replaceDocContent(server, next, "server")).toBe(true);
        expect(updates).toBe(1);
        expect(docFromYDoc(client)).toEqual(normalizeDoc(next));
        expect(docFromYDoc(server)).toEqual(normalizeDoc(next));
    });

    it("concurrent edits from two clients converge to the same document", () => {
        const base = jsonToYState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello world" }] }] });
        const a = new Y.Doc();
        const b = new Y.Doc();
        Y.applyUpdate(a, base);
        Y.applyUpdate(b, base);
        const textOf = (d: Y.Doc) => (d.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText;
        textOf(a).insert(0, "A: ");
        textOf(b).insert(11, " (B)");
        Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
        Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
        expect(docFromYDoc(a)).toEqual(docFromYDoc(b));
        expect(JSON.stringify(docFromYDoc(a))).toContain("A: Hello world (B)");
    });

    it("applying the same update twice or out of order changes nothing", () => {
        const doc = new Y.Doc();
        const log: Uint8Array[] = [];
        doc.on("update", (u: Uint8Array) => log.push(u));
        Y.applyUpdate(doc, jsonToYState(fixture), "x");
        const t = (doc.getXmlFragment(FRAGMENT).get(3) as Y.XmlElement).get(0) as Y.XmlText;
        t.insert(0, "x");
        t.insert(1, "y");
        const copy = new Y.Doc();
        for (const u of [...log].reverse()) Y.applyUpdate(copy, u);
        for (const u of log) Y.applyUpdate(copy, u);
        expect(docFromYDoc(copy)).toEqual(docFromYDoc(doc));
    });
});
