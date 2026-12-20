/**
 * formatSop (lib/sop-follow-up.ts): the SOP block of the "Pluto follow-ups" prompt. Caps that must hold: at most 5 documents,
 * 4,000 characters of text per document, 10,000 characters for the whole block. Inside those caps no document may be silently dropped.
 */
import { describe, expect, it } from "vitest";
import { formatSop, SOP_MAX_CHARS, SOP_MAX_CHARS_PER_DOC, SOP_MAX_DOCS } from "../lib/sop-follow-up.js";

const sentence = (i: number) => `Rule number ${i} says keep the message short and warm.`;
/** about `n` characters of text made of whole sentences, one per line break every few sentences */
const para = (n: number, tag = "a") => {
    let t = "";
    for (let i = 0; t.length < n; i++) t += `${tag}${sentence(i)}${i % 4 === 3 ? "\n" : " "}`;
    return t.slice(0, n);
};
const doc = (title: string, n: number, tag = title) => ({ title, text: para(n, tag) });
const titlesIn = (out: string) => [...out.matchAll(/^### (.*)$/gm)].map((m) => m[1]);

describe("formatSop caps", () => {
    it("keeps the documented caps", () => {
        expect([SOP_MAX_DOCS, SOP_MAX_CHARS_PER_DOC, SOP_MAX_CHARS]).toEqual([5, 4000, 10000]);
    });

    it("five documents of 4,000 characters: every document is present, the whole stays within 10,000", () => {
        const docs = ["One", "Two", "Three", "Four", "Five"].map((t) => doc(t, 4000));
        const out = formatSop(docs);
        expect(titlesIn(out)).toEqual(["One", "Two", "Three", "Four", "Five"]);
        expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
    });

    it("each of five long documents gets a fair share (not just the first two)", () => {
        const out = formatSop(["A", "B", "C", "D", "E"].map((t) => doc(t, 4000)));
        const bodies = out.split(/^### .*$/m).slice(1).map((b) => b.trim());
        expect(bodies).toHaveLength(5);
        for (const b of bodies) expect(b.length).toBeGreaterThan(1500);
        expect(Math.max(...bodies.map((b) => b.length)) - Math.min(...bodies.map((b) => b.length))).toBeLessThan(40);
    });

    it("a cut document ends on a sentence or line boundary with a visible marker", () => {
        const out = formatSop(["A", "B", "C"].map((t) => doc(t, 4000)));
        const bodies = out.split(/^### .*$/m).slice(1).map((b) => b.trim());
        for (const b of bodies) {
            expect(b.endsWith("…")).toBe(true);
            expect(/[.!?]…$/.test(b)).toBe(true);
        }
    });

    it("never drops a document when the total fits: output is exactly the plain blocks (old behaviour)", () => {
        const docs = [{ title: "Tone", text: "Be warm." }, { title: "Offer", text: "Free review." }];
        expect(formatSop(docs)).toBe("### Tone\nBe warm.\n\n### Offer\nFree review.");
    });

    it("exactly at the total cap nothing is cut", () => {
        // three blocks of "### X\n" + text + "\n\n": the sum of the blocks is exactly 10,000
        const h = "### X\n".length + 2;
        const rest = 10000 - 3 * h - 4000 - 3990;
        const docs = [{ title: "X", text: "a".repeat(4000) }, { title: "X", text: "b".repeat(3990) }, { title: "X", text: "c".repeat(rest) }];
        const out = formatSop(docs);
        expect(out).toContain("a".repeat(4000));
        expect(out).toContain("b".repeat(3990));
        expect(out).toContain("c".repeat(rest));
        expect(out).not.toContain("…");
    });

    it("one character over the total cap: the cut is small and no document is dropped", () => {
        const h = "### X\n".length + 2;
        const rest = 10001 - 3 * h - 4000 - 3990;
        const docs = [{ title: "X", text: "a b ".repeat(1000) }, { title: "X", text: "c d ".repeat(1000).slice(0, 3990) }, { title: "X", text: "e f ".repeat(1000).slice(0, rest) }];
        const out = formatSop(docs);
        expect(titlesIn(out)).toHaveLength(3);
        expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
    });

    it("short documents keep all their text; the surplus goes to the long ones", () => {
        const short = { title: "Short", text: "Never mention pricing." };
        const out = formatSop([short, doc("Long1", 4000), doc("Long2", 4000), doc("Long3", 4000), doc("Long4", 4000)]);
        expect(out).toContain("### Short\nNever mention pricing.\n\n");
        expect(titlesIn(out)).toHaveLength(5);
        expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
        expect(out.length).toBeGreaterThan(9500);
    });

    it("never more than 5 documents, never more than 4,000 characters of one document", () => {
        const docs = Array.from({ length: 8 }, (_, i) => doc(`D${i}`, 9000));
        const out = formatSop(docs);
        expect(titlesIn(out)).toEqual(["D0", "D1", "D2", "D3", "D4"]);
        const one = formatSop([doc("Solo", 9000)]);
        expect(one.length).toBeLessThanOrEqual("### Solo\n".length + SOP_MAX_CHARS_PER_DOC);
    });

    it("keeps the order and the titles of the documents", () => {
        const out = formatSop([doc("Zeta", 4000), doc("Alpha", 4000), doc("Mid", 4000)]);
        expect(titlesIn(out)).toEqual(["Zeta", "Alpha", "Mid"]);
    });

    it("empty documents and no documents", () => {
        expect(formatSop([])).toBe("");
        expect(formatSop([{ title: "Empty", text: "" }])).toBe("### Empty");
        const out = formatSop([{ title: "Empty", text: "" }, doc("B", 4000), doc("C", 4000), doc("D", 4000)]);
        expect(titlesIn(out)).toEqual(["Empty", "B", "C", "D"]);
        expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
    });

    it("unicode: a cut never splits an emoji or leaves a broken character", () => {
        const text = "Réponds avec chaleur 😀 et sois bref. ".repeat(200);
        const out = formatSop(["A", "B", "C", "D", "E"].map((t) => ({ title: t, text })));
        expect(titlesIn(out)).toHaveLength(5);
        expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
        expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
        expect(out).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    });

    it("a document with no spaces or breaks is still cut to its share", () => {
        const out = formatSop(["A", "B", "C"].map((t) => ({ title: t, text: "x".repeat(4000) })));
        expect(titlesIn(out)).toEqual(["A", "B", "C"]);
        expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
    });

    it("titles are cleaned and capped at 120 characters as before", () => {
        const out = formatSop([{ title: `<${"T".repeat(200)}>`, text: "body" }]);
        expect(out.split("\n")[0]).toBe(`### ${"T".repeat(120)}`);
    });

    it("random mixes of 1 to 6 documents of 0 to 9,000 characters: the caps hold and no document is dropped", () => {
        let seed = 12345;
        const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
        const sizes = [0, 1, 40, 700, 1999, 2000, 2001, 3333, 3999, 4000, 4001, 9000];
        for (let round = 0; round < 400; round++) {
            const n = 1 + rnd(6);
            const docs = Array.from({ length: n }, (_, i) => doc(`Doc ${i + 1}`, sizes[rnd(sizes.length)]!));
            const out = formatSop(docs);
            expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
            expect(titlesIn(out)).toEqual(docs.slice(0, SOP_MAX_DOCS).map((d) => d.title));
            for (const body of out.split(/^### .*$/m).slice(1)) expect(body.trim().length).toBeLessThanOrEqual(SOP_MAX_CHARS_PER_DOC);
            const plain = docs.slice(0, SOP_MAX_DOCS).map((d) => `### ${d.title}\n${d.text.slice(0, SOP_MAX_CHARS_PER_DOC)}\n\n`).join("");
            if (plain.length <= SOP_MAX_CHARS) expect(out).toBe(plain.trim());
        }
    });

    it("unicode: a text of only emoji (no space to cut at) is cut without a broken pair, whatever the title length", () => {
        for (let t = 1; t <= 6; t++) {
            const out = formatSop(["A", "B", "C"].map((x) => ({ title: x.repeat(t), text: "😀".repeat(2500) })));
            expect(titlesIn(out)).toHaveLength(3);
            expect(out.length).toBeLessThanOrEqual(SOP_MAX_CHARS);
            expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
            expect(out).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        }
    });
});
