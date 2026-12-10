/**
 * Trends are analyzed in batches of items, and the AI names each trend's sources by position INSIDE its batch. Until 2026-11-20 those
 * positions were looked up in the whole list, so trends from the second batch on got another item's title, link and text ("Altar Archive:
 * A Voice Recording Becomes a Memorial Card" with a summary about ChatGPT Ads).
 */
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ calls: [] as any[] }));
vi.mock("../services/trends/ai-trend-analyzer.service.js", async (importOriginal) => ({
    ...(await importOriginal<any>()),
    // every batch says "my trend is about my first item"
    analyzeBatch: vi.fn(async (input: any) => { mocks.calls.push(input.items.map((i: any) => i.title)); return [{ trend_name: `about ${input.items[0].title}`, summary: "s", source_indices: [0] }]; }),
}));

import { analyzeInBatches } from "../services/trends/aggregation.service.js";
import { FEED_CATALOG } from "../services/trends/feed-catalog-system.js";

describe("analyzeInBatches", () => {
    it("shifts each batch's positions to the whole list, so a trend keeps its own items", async () => {
        const matched = Array.from({ length: 12 }, (_, i) => ({ title: `item ${i}` }));
        const { trends, batches } = await analyzeInBatches(["x"], matched, { info() {}, warn() {}, error() {} }, {});
        expect(batches).toBe(mocks.calls.length);
        expect(trends.length).toBe(batches);
        for (const t of trends) {
            const own = t.trend_name.replace("about ", "");
            expect(t.source_indices.map((i: number) => matched[i].title)).toEqual([own]);
        }
        expect(trends.map((t: any) => t.source_indices[0])).toEqual(mocks.calls.map((_: any, b: number) => b * mocks.calls[0].length));
    });
});

describe("industry feeds (migration 196)", () => {
    it("every new catalog feed is also seeded in the migration, and keys are unique", async () => {
        const { readFileSync } = await import("node:fs");
        const { join, dirname } = await import("node:path");
        const { fileURLToPath } = await import("node:url");
        const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "infra", "database", "196-industry-trend-feeds.sql"), "utf8");
        const seeded = [...sql.matchAll(/\(UUID\(\), '([a-z0-9_]+)', '([^']+)'/g)].map((m) => [m[1], m[2]]);
        expect(seeded.length).toBe(48);
        for (const [key, url] of seeded) expect((FEED_CATALOG as any)[key]?.url, key).toBe(url);
        for (const c of ["logistics", "sales", "marketing", "retail"]) expect(Object.values(FEED_CATALOG).some((f: any) => f.category === c), c).toBe(true);
        expect(new Set(seeded.map(([k]) => k)).size).toBe(seeded.length);
    });
});
