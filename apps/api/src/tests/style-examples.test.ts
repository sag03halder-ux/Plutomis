/**
 * Saving the LinkedIn posts that do well as style examples (lib/style-examples.ts). Nothing wrote to feed_training_posts before 2026-11-20,
 * so the post writer never had an example of what works.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn(async () => ({ affectedRows: 1 })) }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute, query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));

import { STYLE_EXAMPLE_MIN_ENGAGEMENT, isStyleExample, saveStyleExamples } from "../lib/style-examples.js";

const LONG = "Nobody watches the product video on your landing page.\n\nVideos don't sell. Conversations do.\n\n" + "So we turned the video into one. ".repeat(10);
beforeEach(() => mocks.execute.mockClear());

describe("isStyleExample", () => {
    it("keeps real posts and leaves out requests, job posts, comment bait and short posts", () => {
        expect(isStyleExample(LONG)).toBe(true);
        for (const t of ["Looking for a Digital Marketing Agency " + "x".repeat(400), "We're hiring! " + "x".repeat(400), "Copy My $3.3M Sales Strategy " + "x".repeat(400), "Short one."]) expect(isStyleExample(t), t.slice(0, 20)).toBe(false);
    });
});

describe("saveStyleExamples", () => {
    it("saves only posts with real engagement, one row per workspace and post, refreshing the counts when seen again", async () => {
        const n = await saveStyleExamples("ws1", "acc1", [
            { post_id: "1", content: LONG, likes: 447, comments: 121, author_name: "A" },
            { post_id: "2", content: LONG, likes: 20, comments: 3 },
            { post_id: "3", content: "Looking for an agency " + "x".repeat(400), likes: 900 },
            { content: LONG, likes: 900 },
        ]);
        expect(n).toBe(1);
        const [sql, params] = mocks.execute.mock.calls[0] as any[];
        expect(sql).toMatch(/ON DUPLICATE KEY UPDATE likes = VALUES\(likes\)/);
        expect(params[0]).toBe("ws1:1");
        expect(params[13]).toBe(568);
        expect(STYLE_EXAMPLE_MIN_ENGAGEMENT).toBe(100);
    });
    it("never throws, so it can never cost the feed run", async () => {
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        await expect(saveStyleExamples("ws1", "acc1", [{ post_id: "1", content: LONG, likes: 500 }])).resolves.toBe(0);
        await expect(saveStyleExamples("", "acc1", [{ post_id: "1", content: LONG, likes: 500 }])).resolves.toBe(0);
    });
    it("the feed run saves its feed before anything else", async () => {
        const { readFileSync } = await import("node:fs");
        const { join, dirname } = await import("node:path");
        const { fileURLToPath } = await import("node:url");
        const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "services", "feed-auto-account.service.ts"), "utf8");
        expect(src).toMatch(/await saveStyleExamples\(String\(settings\.workspace_id\), String\(linkedInAccountId\), allPosts, log\)/);
    });
});
