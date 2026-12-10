/**
 * Trends custom RSS feeds and article links go through the guarded fetch (lib/public-fetch.ts). A workspace member can type any
 * feed address, and feed items can carry any link, so neither may reach an internal service, and a stored link is always http(s).
 * No real network: internal addresses are refused before any connection, and feed bodies come from a mocked fetchPublicText.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/public-fetch.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../lib/public-fetch.js")>();
    return { ...actual, fetchPublicText: vi.fn(actual.fetchPublicText) };
});

import { fetchPublicText } from "../lib/public-fetch.js";
import { runFetcherForSource } from "../services/trends/fetchers/index.js";
import { extractArticleText } from "../services/trends/article-extractor.service.js";
import { httpLinkOrNull } from "../services/trends/utils/safe-link.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const mocked = vi.mocked(fetchPublicText);
const globalFetch = vi.fn(async () => { throw new Error("plain fetch must not be used"); });
const rss = (feedUrl: string) => runFetcherForSource(log, { source_type: "rss_feed", source_config: JSON.stringify({ kind: "rss_feed", feed_url: feedUrl, max_items: 25 }) });

beforeEach(() => { vi.stubGlobal("fetch", globalFetch); });
afterEach(() => { vi.unstubAllGlobals(); globalFetch.mockClear(); mocked.mockClear(); });

describe("custom RSS feed fetch", () => {
    it("never reads an internal address: Loki, Prometheus, the API's metrics, metadata, mapped IPv6", async () => {
        for (const u of [
            "http://127.0.0.1/metrics", "http://localhost/internal/health", "http://localhost:3100/loki/api/v1/labels", "http://172.17.0.1:9090/api/v1/targets",
            "http://169.254.169.254/latest/meta-data/", "http://[::ffff:7f00:1]/metrics", "http://[::ffff:127.0.0.1]/", "http://[::1]/", "http://10.0.0.5/",
            "file:///etc/passwd", "gopher://127.0.0.1:6379/_INFO",
        ]) {
            const out = await rss(u);
            expect(out.items, u).toEqual([]);
            expect(mocked, u).toHaveBeenLastCalledWith(u, expect.objectContaining({ maxBytes: expect.any(Number) }));
        }
        expect(globalFetch).not.toHaveBeenCalled();
    });

    it("parses a fetched feed and stores only http(s) links (relative ones read against the feed address)", async () => {
        mocked.mockResolvedValueOnce({
            status: 200, contentType: "application/rss+xml", finalUrl: "https://feeds.example.com/news/rss.xml",
            body: `<rss><channel>
                <item><title>Good</title><link>https://example.com/a</link><guid>g1</guid><description>one</description></item>
                <item><title>Script</title><link>javascript:alert(document.cookie)</link><guid>g2</guid></item>
                <item><title>Data</title><link>data:text/html,&lt;script&gt;1&lt;/script&gt;</link><guid>g3</guid></item>
                <item><title>Relative</title><link>/news/b</link><guid>g4</guid></item>
                <item><title>No link</title><guid>g5</guid></item>
            </channel></rss>`,
        });
        const out = await rss("https://feeds.example.com/news/rss.xml");
        expect(mocked).toHaveBeenCalledWith("https://feeds.example.com/news/rss.xml", expect.any(Object));
        expect(out.items.map((i: any) => [i.title, i.url])).toEqual([
            ["Good", "https://example.com/a"],
            ["Script", undefined],
            ["Data", undefined],
            ["Relative", "https://feeds.example.com/news/b"],
            ["No link", undefined],
        ]);
        expect(globalFetch).not.toHaveBeenCalled();
    });

    it("a feed the guard refuses (or that fails) gives no items", async () => {
        mocked.mockResolvedValueOnce(null);
        expect((await rss("https://feeds.example.com/redirects-to-internal")).items).toEqual([]);
    });
});

describe("article extraction from feed links", () => {
    it("never reads an internal address", async () => {
        for (const u of ["http://127.0.0.1/metrics", "http://[::ffff:7f00:1]/", "http://localhost/internal/x", "http://169.254.169.254/", "javascript:alert(1)"]) {
            expect(await extractArticleText(u, log), u).toBeNull();
        }
        expect(globalFetch).not.toHaveBeenCalled();
    });

    it("reads a public article through the guarded fetch", async () => {
        const para = "<p>" + "Real article text about the trend. ".repeat(20) + "</p>";
        mocked.mockResolvedValueOnce({ status: 200, contentType: "text/html; charset=utf-8", finalUrl: "https://news.example.com/a", body: `<html><body><nav>menu</nav><article>${para}</article></body></html>` });
        const text = await extractArticleText("https://news.example.com/a", log);
        expect(text).toContain("Real article text");
        expect(text).not.toContain("menu");
        expect(mocked).toHaveBeenCalledWith("https://news.example.com/a", expect.objectContaining({ maxBytes: expect.any(Number) }));
    });

    it("the GitHub README and Reddit thread shortcuts use the guarded fetch too", async () => {
        mocked.mockResolvedValueOnce({ status: 200, contentType: "text/plain", finalUrl: "x", body: "# Readme" });
        expect(await extractArticleText("https://github.com/acme/tool", log)).toBe("# Readme");
        expect(mocked).toHaveBeenLastCalledWith("https://raw.githubusercontent.com/acme/tool/HEAD/README.md", expect.any(Object));
        mocked.mockResolvedValueOnce({ status: 200, contentType: "application/json", finalUrl: "x", body: JSON.stringify([{ data: { children: [{ data: { title: "T", selftext: "Body" } }] } }]) });
        expect(await extractArticleText("https://www.reddit.com/r/sales/comments/abc/x/", log)).toContain("Body");
        expect(mocked).toHaveBeenLastCalledWith("https://www.reddit.com/r/sales/comments/abc/x.json", expect.any(Object));
        expect(globalFetch).not.toHaveBeenCalled();
    });
});

describe("httpLinkOrNull", () => {
    it("keeps absolute http(s) links and drops every other scheme", () => {
        expect(httpLinkOrNull("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
        expect(httpLinkOrNull("  http://example.com  ")).toBe("http://example.com/");
        expect(httpLinkOrNull("/x", "https://feed.example.com/rss")).toBe("https://feed.example.com/x");
        for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x", "mailto:a@b.c", "file:///etc/passwd", "/relative", "", null, undefined, "https://user:pw@example.com/"]) {
            expect(httpLinkOrNull(bad as any), String(bad)).toBeNull();
        }
        expect(httpLinkOrNull("javascript:alert(1)", "https://feed.example.com/")).toBeNull();
    });
});
