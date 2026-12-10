import { describe, expect, it } from "vitest";
import { clipTranscriptForPrompt, transcriptToText } from "../lib/meeting-notes.js";

const MAX = 60_000;
/** A transcript of `n` characters built from numbered lines, so the first and last line are recognisable. */
function transcriptOf(n: number): string {
    const lines: string[] = [];
    let len = 0;
    let i = 0;
    while (len < n) {
        const line = `[${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}] Them: line-${i} ${"word ".repeat(12)}`;
        lines.push(line);
        len += line.length + 1;
        i++;
    }
    const text = lines.join("\n");
    return text.slice(0, n);
}

describe("clipTranscriptForPrompt", () => {
    it("returns a transcript at or under the limit unchanged (10k, 59,999, 60,000)", () => {
        for (const n of [0, 10_000, 59_999, 60_000]) {
            const t = transcriptOf(n);
            expect(t.length).toBe(n);
            expect(clipTranscriptForPrompt(t, MAX, 15_000)).toBe(t);
        }
    });

    it("60,001 characters: stays within the limit, keeps the start and the end, marks the gap", () => {
        const t = transcriptOf(60_001) + "\nLAST-LINE-MARKER done";
        const out = clipTranscriptForPrompt(t, MAX, 15_000);
        expect(out.length).toBeLessThanOrEqual(MAX);
        expect(out.startsWith(t.slice(0, 200))).toBe(true);
        expect(out.endsWith("LAST-LINE-MARKER done")).toBe(true);
        expect(out).toContain("the middle of this long call is left out");
    });

    it("150k characters: about 15,000 from the start, the rest from the end, in order, never over the limit", () => {
        const t = transcriptOf(150_000) + "\n[2:30:00] You: LAST-LINE-MARKER we agree to sign on Friday";
        const out = clipTranscriptForPrompt(t, MAX, 15_000);
        expect(out.length).toBeLessThanOrEqual(MAX);
        expect(out.length).toBeGreaterThan(MAX - 500);
        const marker = out.indexOf("[... the middle");
        expect(marker).toBeGreaterThan(14_000);
        expect(marker).toBeLessThanOrEqual(15_001);
        const headPart = out.slice(0, marker - 1);
        expect(t.startsWith(headPart)).toBe(true);
        expect(t[headPart.length]).toBe("\n"); // the opening ends on a whole line
        expect(out.endsWith("we agree to sign on Friday")).toBe(true);
        // the part after the marker is a true suffix of the transcript, starting on a whole line
        const tail = out.slice(out.indexOf("\n", marker + 10) + 1);
        expect(t.endsWith(tail)).toBe(true);
        expect(tail.startsWith("[")).toBe(true);
    });

    it("keeps line order and timestamps: every kept line is a whole original line", () => {
        const segs = Array.from({ length: 800 }, (_, i) => ({ start_ms: i * 10_000, end_ms: i * 10_000 + 9_000, channel: (i % 2 ? "you" : "them") as "you" | "them", text: `Segment ${i} ${"lorem ipsum ".repeat(12)}` }));
        const full = transcriptToText(segs as any);
        const original = new Set(full.split("\n"));
        const out = clipTranscriptForPrompt(full, MAX, 15_000);
        const kept = out.split("\n").filter((l) => !l.startsWith("[...") && l !== "");
        expect(full.length).toBeGreaterThan(MAX);
        for (const l of kept) expect(original.has(l), l).toBe(true);
        const idx = kept.map((l) => Number(/Segment (\d+)/.exec(l)![1]));
        expect([...idx].sort((a, b) => a - b)).toEqual(idx);
        expect(idx[0]).toBe(0);
        expect(idx[idx.length - 1]).toBe(799);
    });

    it("one huge line with no line breaks still fits the limit and keeps both ends", () => {
        const t = "A".repeat(20_000) + "B".repeat(100_000) + "Z".repeat(20_000);
        const out = clipTranscriptForPrompt(t, MAX, 15_000);
        expect(out.length).toBeLessThanOrEqual(MAX);
        expect(out.startsWith("A")).toBe(true);
        expect(out.endsWith("Z")).toBe(true);
    });
});
