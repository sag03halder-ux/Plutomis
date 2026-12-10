/**
 * Long document AI tidy-up: splitting at safe boundaries, per part verification and fallback, ordering, concurrency and the
 * total time budget (an injected clock). The model is a fake; the strict word and link checks are the real ones.
 */
import { describe, expect, it } from "vitest";
import { CLEANUP_MAX_CHARS, CLEANUP_PIECE_CHARS, cleanupMarkdown, splitForCleanup } from "../services/docs-brain/import/import.service.js";
import type { LlmFn } from "../services/bot/llm.js";


const member = { userId: "u", role: "member" };
const join = (parts: { body: string; gap: string }[]) => parts.map((p) => p.body + p.gap).join("");
const documentOf = (m: string) => m.replace(/^<<<DOCUMENT\n/, "").replace(/\nDOCUMENT>>>$/, "");

/** A fake model: gets the quoted part, answers through `reply(text, callIndex)`. */
const fakeModel = (reply: (doc: string, n: number) => string | Error | Promise<string | Error>) => {
    const docs: string[] = [];
    let active = 0;
    let maxActive = 0;
    const fn: LlmFn & { docs: string[]; maxActive: () => number } = Object.assign(
        (async (req: any) => {
            const doc = documentOf(req.messages[1].content);
            const n = docs.push(doc) - 1;
            active++; maxActive = Math.max(maxActive, active);
            try {
                await new Promise((r) => setTimeout(r, 5));
                const out = await reply(doc, n);
                if (out instanceof Error) throw out;
                return { text: out, tokensIn: 1, tokensOut: 1, model: "fake" };
            } finally { active--; }
        }) as LlmFn,
        { docs, maxActive: () => maxActive },
    );
    return fn;
};

/** N sections, each "## Section i" plus paragraphs, about `chars` characters each. */
const bigDoc = (sections: number, chars = 3000) => {
    const out: string[] = [];
    for (let i = 1; i <= sections; i++) {
        const words = Array.from({ length: Math.ceil(chars / 8) }, (_, k) => `w${i}x${k}`).join(" ");
        out.push(`## Section ${i}\n\n${words}`);
    }
    return out.join("\n\n");
};
/** the "tidy" the fake model applies: promote the first heading to level one (a structure only change) */
const tidy = (doc: string) => doc.replace(/^## /m, "# ");

describe("splitForCleanup", () => {
    it("puts the parts back together exactly, closes parts at headings, and keeps each part at or under the limit when it can", () => {
        const md = bigDoc(10, 3000);
        const parts = splitForCleanup(md, 7000);
        expect(join(parts)).toBe(md);
        expect(parts.length).toBeGreaterThan(3);
        for (const p of parts) expect(p.body.length).toBeLessThanOrEqual(7000);
        // every part after the first starts at a heading or a paragraph start, never mid paragraph
        for (const p of parts.slice(1)) expect(p.body.startsWith("## ") || /^w\d+x0\b/.test(p.body)).toBe(true);
        expect(splitForCleanup("short", 7000)).toEqual([{ body: "short", gap: "" }]);
    });

    it("keeps uneven blank lines and heading-without-blank-line boundaries intact", () => {
        const md = "# A\ntext a\n\n\n\n## B\nline\nmore\n# C\n\nlast";
        expect(join(splitForCleanup(md, 12))).toBe(md);
    });

    it("never cuts inside a fenced code block (blank lines and headings inside it), even a tilde fence", () => {
        const code = "```js\nconst a = 1;\n\n# not a heading\n\nconst b = 2;\n```";
        const tilde = "~~~\nline\n\n## still code\n~~~";
        const md = `intro paragraph\n\n${code}\n\nmiddle paragraph\n\n${tilde}\n\nend`;
        const parts = splitForCleanup(md, 20);
        expect(join(parts)).toBe(md);
        const bodies = parts.map((p) => p.body);
        expect(bodies.some((b) => b.includes(code))).toBe(true);
        expect(bodies.some((b) => b.includes(tilde))).toBe(true);
    });

    it("never splits a table or a paragraph, and a block longer than the limit becomes a part of its own", () => {
        const table = "| a | b |\n|---|---|\n" + Array.from({ length: 40 }, (_, i) => `| row${i} | value${i} |`).join("\n");
        const longParagraph = "word ".repeat(400).trim();
        const md = `# T\n\n${table}\n\n${longParagraph}\n\nafter`;
        const parts = splitForCleanup(md, 200);
        expect(join(parts)).toBe(md);
        expect(parts.some((p) => p.body.includes("| row0 |") && p.body.includes("| row39 |"))).toBe(true);
        expect(parts.some((p) => p.body === longParagraph)).toBe(true);
        expect(parts.filter((p) => p.body.includes("word word")).length).toBe(1);
    });

    it("an unclosed fence runs to the end as one block", () => {
        const md = "para\n\n```\ncode\n\nmore code\n\n# x";
        const parts = splitForCleanup(md, 10);
        expect(join(parts)).toBe(md);
        expect(parts[parts.length - 1]!.body.startsWith("```")).toBe(true);
    });
});

describe("cleanupMarkdown on a long document", () => {
    it("accepts documents beyond the old 24,000 character limit up to the import cap, tidies each part with the same prompt, and keeps the order", async () => {
        const md = bigDoc(12, 4000); // about 50,000 characters
        expect(md.length).toBeGreaterThan(40_000);
        const model = fakeModel((doc) => tidy(doc));
        const out = await cleanupMarkdown(member, md, model);
        expect(out.pieces_total).toBeGreaterThan(3);
        expect(out.pieces_accepted).toBe(out.pieces_total);
        expect(out.pieces_rejected).toBe(0);
        expect(out.accepted).toBe(true);
        expect(out.warnings).toEqual([]);
        // every part was sent (data in the user message, the one system prompt)
        expect(model.docs.every((d) => d.length <= CLEANUP_PIECE_CHARS)).toBe(true);
        // order is the original order: the sections still appear 1..12 and the text is the original apart from the heading change
        const order = [...out.markdown.matchAll(/^#{1,2} Section (\d+)/gm)].map((m) => Number(m[1]));
        expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
        expect(out.changed_lines).toBeGreaterThan(0);
        expect(out.diff.filter((l) => l.op === "add").length).toBe(out.pieces_total);
        // the diff, with additions and deletions removed on the respective side, reproduces both texts
        expect(out.diff.filter((l) => l.op !== "add").map((l) => l.text).join("\n")).toBe(md);
        expect(out.diff.filter((l) => l.op !== "del").map((l) => l.text).join("\n")).toBe(out.markdown);
        expect(CLEANUP_MAX_CHARS).toBe(150_000);
    });

    it("runs at most three parts at a time", async () => {
        const model = fakeModel((doc) => doc);
        const out = await cleanupMarkdown(member, bigDoc(20, 4000), model);
        expect(out.pieces_total).toBeGreaterThan(5);
        expect(model.maxActive()).toBe(3);
    });

    it("a part that changes the wording keeps its original text with a warning, the others are still tidied", async () => {
        const md = bigDoc(12, 4000);
        const model = fakeModel((doc, n) => (doc.includes("## Section 5") ? doc.replace(/w5x(\d)\d? /g, "reworded$1 ") : tidy(doc)));
        const out = await cleanupMarkdown(member, md, model);
        expect(out.pieces_rejected).toBe(1);
        expect(out.pieces_accepted).toBe(out.pieces_total - 1);
        expect(out.accepted).toBe(true);
        expect(out.warnings).toHaveLength(1);
        expect(out.warnings[0]).toMatch(/^Part \d+ of \d+ was left as it was/);
        expect(out.markdown).toContain("w5x1 w5x2 ");
        expect(out.markdown).not.toContain("reworded");
        // the rejected part is untouched, the order and the other sections are intact
        const order = [...out.markdown.matchAll(/^#{1,2} Section (\d+)/gm)].map((m) => Number(m[1]));
        expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
        expect(out.markdown).toContain("## Section 5");
    });

    it("a part whose link was changed, a part that errors and a part with an unusable answer each keep their original", async () => {
        const md = "# One\nSee https://acme.test/a for details.\n\n## Two\nplain text two\n\n## Three\nplain text three";
        const model = fakeModel((doc) => {
            if (doc.includes("acme.test/a")) return doc.replace("/a", "/b");
            if (doc.includes("text two")) return new Error("model down");
            return "";
        });
        const out = await cleanupMarkdown(member, md, model, undefined, { pieceChars: 30 });
        expect(out.pieces_total).toBe(3);
        expect(out.pieces_rejected).toBe(3);
        expect(out.accepted).toBe(false);
        expect(out.markdown).toBe(md);
        expect(out.diff).toEqual([]);
        expect(out.warnings).toEqual([
            expect.stringMatching(/Part 1 of 3.*links/),
            expect.stringMatching(/Part 2 of 3.*could not run/),
            expect.stringMatching(/Part 3 of 3.*usable answer/),
        ]);
    });

    it("a single block too long for the model is left unchanged without a model call, the rest is tidied", async () => {
        const huge = "word ".repeat(5000).trim(); // 24,999 characters, one paragraph
        const md = `## Intro\n\nshort text\n\n${huge}\n\n## Outro\n\nend text`;
        const model = fakeModel((doc) => tidy(doc));
        const out = await cleanupMarkdown(member, md, model);
        expect(model.docs.some((d) => d.includes("word word"))).toBe(false);
        expect(out.pieces_rejected).toBe(1);
        expect(out.warnings[0]).toMatch(/too long/);
        expect(out.markdown).toContain(huge);
        expect(out.accepted).toBe(true);
    });

    it("a long paragraph that fits the model limit is sent whole", async () => {
        const para = "word ".repeat(3000).trim(); // 14,999 characters, over the 12,000 target but under the hard limit
        const md = `## Intro\n\nshort\n\n${para}\n\nlast`;
        const model = fakeModel((doc) => doc);
        const out = await cleanupMarkdown(member, md, model);
        expect(model.docs.some((d) => d === para)).toBe(true);
        expect(out.pieces_rejected).toBe(0);
    });

    it("stops starting parts when the time budget is used up: the rest keep their original with a warning", async () => {
        let clock = 0;
        const md = bigDoc(12, 4000);
        // each model call "takes" 30 s on the injected clock; one at a time so the order of events is fixed
        const model = fakeModel((doc) => { clock += 30_000; return tidy(doc); });
        const out = await cleanupMarkdown(member, md, model, undefined, { now: () => clock, budgetMs: 100_000, concurrency: 1 });
        // parts start at 0, 30, 60, 90 s (the fourth begins with 10 s left); from the fifth on the budget is gone
        expect(out.pieces_accepted).toBe(4);
        expect(out.pieces_rejected).toBe(out.pieces_total - 4);
        expect(out.warnings.every((w) => /time ran out/.test(w))).toBe(true);
        expect(model.docs).toHaveLength(4);
        expect(out.accepted).toBe(true);
        expect(out.markdown).toContain("## Section 12");
        const order = [...out.markdown.matchAll(/^#{1,2} Section (\d+)/gm)].map((m) => Number(m[1]));
        expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    });

    it("a model call that never answers is cut off at the budget and that part keeps its original", async () => {
        const never = (() => new Promise(() => undefined)) as unknown as LlmFn;
        const md = "## A\n\nsome words here";
        const out = await cleanupMarkdown(member, md, never, undefined, { budgetMs: 1000 });
        expect(out).toMatchObject({ accepted: false, markdown: md, pieces_total: 1, pieces_rejected: 1 });
        expect(out.warnings[0]).toMatch(/too long/);
    }, 10_000);

    it("a part that is itself a code block is not unwrapped when the model returns it as it is", async () => {
        const md = "```js\nconst a = 1;\n```";
        const out = await cleanupMarkdown(member, md, fakeModel((doc) => doc));
        expect(out.markdown).toBe(md);
        expect(out.accepted).toBe(true);
    });

    it("refuses a document over the import cap with a plain message, and nothing is sent to the model", async () => {
        const model = fakeModel((doc) => doc);
        await expect(cleanupMarkdown(member, "x ".repeat(80_000), model)).rejects.toMatchObject({ status: 413, code: "too_large", message: expect.stringMatching(/up to 150,000 characters/) });
        expect(model.docs).toHaveLength(0);
    });
});
