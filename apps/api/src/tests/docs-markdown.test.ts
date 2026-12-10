/** Docs content helpers: allowlist, markdown round trip, refs extraction from TipTap JSON, suggestion splicing. */
import { describe, expect, it } from "vitest";
import { DocContentError, blockToMd, docRefs, docToMarkdown, hashMarkdown, markdownToBlocks, markdownToDoc, refsAsText, topLevelBlocks, validateDocJson } from "../lib/doc-markdown.js";
import { applySuggestionToDoc, compileContent, snapshotDue } from "../services/docs.service.js";

const t = (text: string, marks?: any[]) => ({ type: "text", text, ...(marks ? { marks } : {}) });
const p = (...content: any[]) => ({ type: "paragraph", content });
const mention = (entityType: string, entityId: string, label: string) => ({ type: "mention", attrs: { entityType, entityId, label } });
const doc = (...content: any[]) => ({ type: "doc", content });

const sample = doc(
    { type: "heading", attrs: { level: 2 }, content: [t("ICP")] },
    p(t("Talk to "), mention("user", "u-1", "Ann"), t(" about "), t("pricing", [{ type: "bold" }]), t(" and "), t("the site", [{ type: "link", attrs: { href: "https://example.com" } }])),
    { type: "bulletList", content: [{ type: "listItem", content: [p(t("one")), { type: "bulletList", content: [{ type: "listItem", content: [p(t("nested"))] }] }] }, { type: "listItem", content: [p(t("two"))] }] },
    { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [p(t("done"))] }, { type: "taskItem", attrs: { checked: false }, content: [p(t("todo"))] }] },
    { type: "callout", attrs: { kind: "warning" }, content: [p(t("Mind the limits"))] },
    { type: "codeBlock", attrs: { language: "js" }, content: [t("const a = 1;")] },
    { type: "table", content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [p(t("Role"))] }, { type: "tableHeader", content: [p(t("Pain"))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [p(t("CMO"))] }, { type: "tableCell", content: [p(t("a | b"))] }] },
    ] },
    { type: "horizontalRule" },
);

describe("validateDocJson", () => {
    it("accepts the editor's nodes", () => expect(() => validateDocJson(sample)).not.toThrow());
    it("rejects an unknown node, an unknown mark, a javascript: link and a bad mention", () => {
        expect(() => validateDocJson(doc({ type: "script" }))).toThrow(DocContentError);
        expect(() => validateDocJson(doc(p(t("x", [{ type: "sparkle" }]))))).toThrow(/mark/);
        expect(() => validateDocJson(doc(p(t("x", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]))))).toThrow(/Links/);
        expect(() => validateDocJson(doc(p(mention("bogus", "1", "x"))))).toThrow(/mention/);
        expect(() => validateDocJson(doc(p(mention("user", "bad id", "x"))))).toThrow(/mention/);
        expect(() => validateDocJson({ type: "paragraph" })).toThrow(/root/);
    });
    it("rejects absurd nesting", () => {
        let node: any = p(t("x"));
        for (let i = 0; i < 40; i++) node = { type: "blockquote", content: [node] };
        expect(() => validateDocJson(doc(node))).toThrow(/deeply/);
    });
});

describe("refs extraction from TipTap JSON", () => {
    it("finds every mention once, in order, including inside lists and tables", () => {
        const d = doc(
            p(mention("lead", "l-1", "Bo"), t(" "), mention("lead", "l-1", "Bo again")),
            { type: "bulletList", content: [{ type: "listItem", content: [p(mention("doc", "d-2", "Playbook"))] }] },
            { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [p(mention("campaign", "c-1", "Q4"))] }] }] },
        );
        expect(docRefs(d as any).map((r) => `${r.type}/${r.id}`)).toEqual(["lead/l-1", "doc/d-2", "campaign/c-1"]);
    });
    it("ignores a mention with an unknown type", () => {
        expect(docRefs(doc(p({ type: "mention", attrs: { entityType: "nope", entityId: "x" } })) as any)).toEqual([]);
    });
});

describe("markdown", () => {
    it("writes mentions as gp: refs and the rest as GFM", () => {
        const md = docToMarkdown(sample as any);
        expect(md).toContain("## ICP");
        expect(md).toContain("[Ann](gp:user/u-1)");
        expect(md).toContain("**pricing**");
        expect(md).toContain("[the site](https://example.com)");
        expect(md).toContain("- one\n  - nested");
        expect(md).toContain("- [x] done");
        expect(md).toContain("> [!WARNING]\n> Mind the limits");
        expect(md).toContain("```js\nconst a = 1;\n```");
        expect(md).toContain("| Role | Pain |\n| --- | --- |\n| CMO | a \\| b |");
    });
    it("round-trips: markdown of the parsed markdown is the same markdown, and mentions survive", () => {
        const md = docToMarkdown(sample as any);
        const again = markdownToDoc(md);
        expect(docToMarkdown(again)).toBe(md);
        expect(docRefs(again).map((r) => `${r.type}/${r.id}`)).toEqual(["user/u-1"]);
        expect(() => validateDocJson(again)).not.toThrow();
    });
    it("escapes text that would read as markdown", () => {
        const d = doc(p(t("*not bold* and # not a heading [x](y)")), p(t("# starts like a heading")));
        const md = docToMarkdown(d as any);
        const back = markdownToDoc(md);
        expect(docToMarkdown(back)).toBe(md);
        expect(back.content![0].content![0].marks).toBeUndefined();
        expect(back.content![1].type).toBe("paragraph");
    });
    it("the hash follows the markdown, not the JSON shape", () => {
        expect(hashMarkdown(docToMarkdown(doc(p(t("a"))) as any))).toBe(hashMarkdown("a"));
        expect(compileContent(doc(p(t("a")))).hash).toBe(hashMarkdown("a"));
    });
    it("an empty document compiles to empty markdown", () => {
        expect(compileContent({ type: "doc", content: [] }).md).toBe("");
    });
    it("refsAsText gives the agent ids, and export plain names", () => {
        const md = "Ask [Ann](gp:user/u-1) now";
        expect(refsAsText(md)).toBe("Ask @Ann (user:u-1) now");
        expect(refsAsText(md, false)).toBe("Ask Ann now");
    });
    it("a link or ref with an unsafe target is left as text", () => {
        const d = markdownToDoc("[x](javascript:alert(1)) and [y](gp:bogus/1)");
        expect(JSON.stringify(d)).not.toContain('"link"');
        expect(docRefs(d)).toEqual([]);
    });
});

describe("applySuggestionToDoc", () => {
    const base = doc(p(t("one")), p(), p(t("two")), p(t("three"))) as any;
    it("numbers blocks without counting empty paragraphs", () => {
        expect(topLevelBlocks(base)).toEqual(["one", "two", "three"]);
    });
    it("replaces a block range", () => {
        const out = applySuggestionToDoc(base, { mode: "replace_blocks", from_block: 1, to_block: 2, proposed_md: "TWO\n\nTWO B" });
        expect(topLevelBlocks(out)).toEqual(["one", "TWO", "TWO B", "three"]);
    });
    it("inserts when from equals to, and appends at the end", () => {
        expect(topLevelBlocks(applySuggestionToDoc(base, { mode: "replace_blocks", from_block: 0, to_block: 0, proposed_md: "zero" }))).toEqual(["zero", "one", "two", "three"]);
        expect(topLevelBlocks(applySuggestionToDoc(base, { mode: "replace_blocks", from_block: 3, to_block: 3, proposed_md: "four" }))).toEqual(["one", "two", "three", "four"]);
    });
    it("deletes with an empty replacement", () => {
        expect(topLevelBlocks(applySuggestionToDoc(base, { mode: "replace_blocks", from_block: 0, to_block: 1, proposed_md: "" }))).toEqual(["two", "three"]);
    });
    it("a range that no longer fits is stale", () => {
        expect(() => applySuggestionToDoc(base, { mode: "replace_blocks", from_block: 2, to_block: 9, proposed_md: "x" })).toThrow(/no longer fits/);
    });
    it("replace_all parses the whole markdown", () => {
        expect(docToMarkdown(applySuggestionToDoc(base, { mode: "replace_all", from_block: null, to_block: null, proposed_md: "# New\n\ntext" }))).toBe("# New\n\ntext");
    });
    it("markdownToBlocks drops empty paragraphs", () => expect(markdownToBlocks("").length).toBe(0));
});

describe("snapshotDue", () => {
    const now = new Date("2026-10-31T12:00:00Z");
    it("is due when never taken, or at least N minutes old; not before", () => {
        expect(snapshotDue(null, now, 10)).toBe(true);
        expect(snapshotDue("2026-10-31T11:49:00Z", now, 10)).toBe(true);
        expect(snapshotDue("2026-10-31T11:50:00Z", now, 10)).toBe(true);
        expect(snapshotDue("2026-10-31T11:51:00Z", now, 10)).toBe(false);
    });
});
