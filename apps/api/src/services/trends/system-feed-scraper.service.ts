/**
 * Phase 9.6 — System-level centralized feed scraper.
 *
 * Architecture:
 * - One scrape per feed per interval (system-wide), shared across all user monitors.
 * - 90 feeds scraped in parallel (~40s total with concurrency=15), runs twice daily (midnight & noon UTC).
 * - Articles upserted into system_articles; **every** new article has its full body extracted
 *   in the background (concurrency=8) so the AI analyzer has a real article, not an RSS teaser.
 * - User monitors query the master pool → zero per-user scraping.
 *
 * Flow:
 *   cron:system-scrape-feeds (every 12h)
 *     → scrapeAllFeeds()
 *       → upsertArticles()                  [persists metadata + RSS teaser for new links only]
 *         → extractBodiesInBackground()     [fires off body fetches for EVERY new article]
 */
import { XMLParser } from "fast-xml-parser";
import { execute, query } from "@plutomis/db";
import { extractArticleText } from "./article-extractor.service.js";
import { httpLinkOrNull } from "./utils/safe-link.js";
// fast-xml-parser configured for RSS/Atom feeds:
// - cdataPropName: "___cdata" → CDATA sections are stored as { ___cdata: "content" }
// - attributeNamePrefix: "@_" → XML attributes become { "@_href": "...", "@_rel": "..." }
// - ignoreAttributes: false → we read link hrefs from attributes
// - textNodeName: "#text" → mixed content uses #text
const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    cdataPropName: "___cdata",
    alwaysCreateTextNode: false,
    parseAttributeValue: false,
    parseTagValue: false,
});
// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
const MAX_ITEMS_PER_FEED = 100;
const SCRAPE_CONCURRENCY = 15;
const CONTENT_EXTRACT_CONCURRENCY = 8;
const AI_ANALYSIS_CONCURRENCY = 3;
// ---------------------------------------------------------------------------
// RSSHub integration
//
// All feed URLs are stored in DB with the correct source:
//   - http://rsshub:1200/<route>   → feeds with RSSHub routes (29 feeds)
//   - https://...                  → direct RSS for feeds without RSSHub routes
//
// The scraper just fetches whatever URL is in feed_url — no fallback needed.
// RSSHub provides User-Agent rotation, caching, and anti-bot bypass.
// ---------------------------------------------------------------------------
/**
 * Scrape all enabled feeds from system_feed_sources in parallel.
 * Returns per-feed results and a total summary.
 */
export async function scrapeAllFeeds(db, log) {
    // Load feed registry
    const feedRows = await query(`SELECT * FROM system_feed_sources WHERE is_enabled = 1`, []);
    if (feedRows.length === 0) {
        log.warn("[system-scrape] no feeds enabled in registry");
        return { total_fetched: 0, total_new: 0, feeds_scraped: 0, feeds_failed: 0, results: [] };
    }
    log.info({ feed_count: feedRows.length, feeds: feedRows.map(f => f.feed_key) }, "[system-scrape] starting full scrape");
    // Scrape all feeds in parallel batches
    const results = [];
    let totalFetched = 0;
    let totalNew = 0;
    let feedsFailed = 0;
    for (let i = 0; i < feedRows.length; i += SCRAPE_CONCURRENCY) {
        const batch = feedRows.slice(i, i + SCRAPE_CONCURRENCY);
        const batchResults = await Promise.all(batch.map(row => scrapeSingleFeed(db, log, row)));
        for (const r of batchResults) {
            results.push(r);
            totalFetched += r.fetched;
            totalNew += r.new_articles;
            if (r.errors.length > 0)
                feedsFailed++;
        }
        log.info({ progress: Math.min(i + SCRAPE_CONCURRENCY, feedRows.length), total: feedRows.length }, "[system-scrape] batch complete");
    }
    const feedsScraped = results.filter(r => r.errors.length === 0).length;
    log.info({ total_fetched: totalFetched, total_new: totalNew, feeds_scraped: feedsScraped, feeds_failed: feedsFailed }, "[system-scrape] full scrape complete");
    return { total_fetched: totalFetched, total_new: totalNew, feeds_scraped: feedsScraped, feeds_failed: feedsFailed, results };
}
// ---------------------------------------------------------------------------
// Single feed scraper
// ---------------------------------------------------------------------------
async function scrapeSingleFeed(db, log, feed) {
    const start = Date.now();
    let items = [];
    try {
        // Fetch whatever URL is stored in DB — RSSHub route or direct RSS.
        // No fallback logic needed: DB URLs are pre-configured correctly.
        const res = await fetch(feed.feed_url, {
            headers: { "User-Agent": "plutomis/1.0 (+https://plutomis.com)" },
            signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok)
            throw new Error(`HTTP ${res.status}`);
        const xml = await res.text();
        items = parseRssFeed(xml, feed.feed_key, feed.feed_label ?? feed.feed_key).slice(0, MAX_ITEMS_PER_FEED);
        log.info({ feed_key: feed.feed_key, url: feed.feed_url, items: items.length }, "[scrape] fetch OK");
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await recordFeedError(db, feed.feed_key, msg);
        return { feed_key: feed.feed_key, fetched: 0, new_articles: 0, errors: [msg], elapsed_ms: Date.now() - start };
    }
    if (items.length === 0) {
        await recordFeedSuccess(db, feed.feed_key, 0);
        return { feed_key: feed.feed_key, fetched: 0, new_articles: 0, errors: [], elapsed_ms: Date.now() - start };
    }
    const { newCount } = await upsertArticles(db, items, log);
    await recordFeedSuccess(db, feed.feed_key, items.length);
    return {
        feed_key: feed.feed_key,
        fetched: items.length,
        new_articles: newCount,
        errors: [],
        elapsed_ms: Date.now() - start,
    };
}
// ---------------------------------------------------------------------------
// RSS / Atom / RDF parser — using fast-xml-parser for CDATA + attribute support
// ---------------------------------------------------------------------------
/**
 * Extract plain text from a field that may be:
 * - a plain string
 * - { ___cdata: "content" }
 * - { "#text": "content" }
 * - { ___cdata: "...", "@_type": "html" }
 */
function extractText(val) {
    if (!val)
        return "";
    if (typeof val === "string")
        return decodeHtmlEntities(val.trim());
    if (typeof val === "object") {
        const obj = val;
        if (obj.___cdata)
            return decodeHtmlEntities(String(obj.___cdata).trim());
        const textVal = obj["#text"];
        if (textVal != null)
            return decodeHtmlEntities(String(textVal).trim());
    }
    return decodeHtmlEntities(String(val).trim());
}
/**
 * Extract href from a <link> that may be a string, { "@_href": "..." } (Atom),
 * or a CDATA / attributed text node ({ ___cdata } or { "#text" }): without the
 * last two a whole feed was stored with the URL "[object Object]".
 */
export function extractLink(val) {
    if (!val)
        return "";
    if (typeof val === "string")
        return val.trim();
    if (typeof val === "object") {
        const obj = val;
        if (obj["@_href"])
            return String(obj["@_href"]).trim();
        const text = obj.___cdata ?? obj["#text"];
        if (typeof text === "string")
            return text.trim();
        return "";
    }
    return String(val).trim();
}
/** Extract the best alternate link href from an Atom entry's link array or single link */
function extractAtomLink(links) {
    if (!links)
        return "";
    const arr = Array.isArray(links) ? links : [links];
    for (const link of arr) {
        if (typeof link === "object" && link !== null) {
            const obj = link;
            if (obj["@_rel"] === "alternate" && obj["@_href"])
                return String(obj["@_href"]).trim();
        }
    }
    // Fallback: first link with href
    for (const link of arr) {
        const href = extractLink(link);
        if (href)
            return href;
    }
    return "";
}
function parseRssFeed(xml, sourceFeed, feedLabel) {
    const parsed = xmlParser.parse(xml);
    if (!parsed)
        return [];
    const isAtom = !!parsed.feed;
    if (isAtom)
        return parseAtom(parsed.feed, sourceFeed, feedLabel);
    return parseRss(parsed, sourceFeed, feedLabel);
}
function parseAtom(feed, sourceFeed, feedLabel) {
    const items = [];
    const rawEntries = feed.entry;
    if (!rawEntries)
        return [];
    const entries = Array.isArray(rawEntries) ? rawEntries : [rawEntries];
    for (const entry of entries) {
        if (!entry || typeof entry !== "object")
            continue;
        const e = entry;
        const rawTitle = e.title;
        const title = stripHtml(extractText(rawTitle));
        const links = e.link;
        const link = extractAtomLink(links);
        const description = extractText(e.summary ?? e.content ?? null);
        const authorRaw = e.author;
        const author = authorRaw ? extractText(authorRaw.name ?? authorRaw) : null;
        const publishedRaw = e.published ?? e.updated ?? null;
        const published = parseDate(extractText(publishedRaw) || null);
        const id = extractText(e.id ?? link);
        const externalId = `atom-${hashString(id || link)}`;
        if (!title || !link)
            continue;
        items.push({
            source_feed: sourceFeed,
            external_id: externalId,
            title: title.slice(0, 1000),
            description: description.slice(0, 5000) || null,
            url: normalizeRssUrl(link),
            content: description.slice(0, 8000) || null,
            author: author || null,
            published_at: published,
            raw_score: calcScore(published),
            feed_label: feedLabel,
        });
    }
    return items;
}
function parseRss(parsed, sourceFeed, feedLabel) {
    const items = [];
    // RSS: parsed.rss.channel.item[]
    // RDF:  parsed["rdf:RDF"]?.item[] (DW News and similar)
    let rawItems = null;
    const rssChannel = parsed.rss?.channel;
    if (rssChannel && rssChannel.item) {
        rawItems = rssChannel.item;
    }
    else {
        const rdfRDF = parsed["rdf:RDF"];
        if (rdfRDF?.item)
            rawItems = rdfRDF.item;
    }
    if (!rawItems)
        return [];
    const entries = Array.isArray(rawItems) ? rawItems : [rawItems];
    for (const raw of entries) {
        if (!raw || typeof raw !== "object")
            continue;
        const item = raw;
        const rawTitle = item.title;
        const title = stripHtml(extractText(rawTitle));
        const rawLink = item.link ?? item.guid;
        const link = extractLink(rawLink);
        const rawDesc = item.description ?? item["content:encoded"];
        const description = extractText(rawDesc);
        const authorRaw = item.author ?? item["dc:creator"];
        const author = extractText(authorRaw) || null;
        const pubDateRaw = item.pubDate ?? item["dc:date"] ?? null;
        const pubDate = parseDate(extractText(pubDateRaw) || null);
        const guid = extractText(item.guid ?? link);
        const externalId = `rss-${hashString(guid || link)}`;
        if (!title)
            continue;
        const url = normalizeRssUrl(link);
        items.push({
            source_feed: sourceFeed,
            external_id: externalId,
            title: title.slice(0, 1000),
            description: description.slice(0, 5000) || null,
            url,
            content: description.slice(0, 8000) || null,
            author,
            published_at: pubDate,
            raw_score: calcScore(pubDate),
            feed_label: feedLabel,
        });
    }
    return items;
}
// ---------------------------------------------------------------------------
// Article upsert
// ---------------------------------------------------------------------------
async function upsertArticles(db, articles, log) {
    if (articles.length === 0)
        return { newCount: 0, newArticleIds: [] };
    const now = new Date();
    const values = [];
    const placeholders = [];
    for (const a of articles) {
        placeholders.push("(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        values.push(a.source_feed, a.external_id, a.title, a.description ?? null, a.url, a.content ?? null, a.author ?? null, a.published_at ?? null, a.raw_score, a.feed_label ?? null, now, now);
    }
    // UPSERT: insert, on duplicate key update last_seen_at and content (if new content is available)
    const sql = `
    INSERT INTO system_articles
      (source_feed, external_id, title, description, url, content, author, published_at, raw_score, feed_label, first_seen_at, last_seen_at)
    VALUES ${placeholders.join(", ")}
    ON DUPLICATE KEY UPDATE
      last_seen_at = VALUES(last_seen_at),
      title = VALUES(title),
      description = COALESCE(VALUES(description), description),
      raw_score = GREATEST(VALUES(raw_score), raw_score)`;
    await execute(sql, values);
    const newCountResult = await query(`SELECT COUNT(*) as cnt FROM system_articles
     WHERE first_seen_at >= ? AND source_feed IN (${articles.map(() => "?").join(",")})`, [now, ...articles.map(a => a.source_feed)]);
    const newCount = newCountResult[0]?.cnt ?? 0;
    // Collect the new article IDs (source_feed, external_id) + URL for follow-up body extraction
    // We need URLs, so re-query the just-inserted rows.
    const newRows = await query(`SELECT source_feed, external_id, url FROM system_articles
     WHERE first_seen_at >= ? AND source_feed IN (${articles.map(() => "?").join(",")})`, [now, ...articles.map(a => a.source_feed)]);
    // Body extraction runs for EVERY new article — no filter on RSS content length.
    // Even when the RSS already provides a long description (Medium, dev.to, etc.), the
    // actual page body is cleaner, more complete, and gives the AI analyzer real signal.
    const needsExtraction = [];
    for (const r of newRows) {
        if (r.url)
            needsExtraction.push(r);
    }
    // Background-extract article body for new articles so the AI analyzer has full content
    if (needsExtraction.length > 0) {
        log.info({ count: needsExtraction.length }, "[system-scrape] extracting article bodies for every new article");
        extractBodiesInBackground(db, log, needsExtraction);
    }
    return { newCount, newArticleIds: needsExtraction };
}
// ---------------------------------------------------------------------------
// Background body extraction (fire-and-forget — does not block the scrape)
// ---------------------------------------------------------------------------
async function extractBodiesInBackground(db, log, items) {
    // Run async; do not await — caller continues.
    (async () => {
        const concurrency = CONTENT_EXTRACT_CONCURRENCY;
        let cursor = 0;
        const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
            while (cursor < items.length) {
                const idx = cursor++;
                const item = items[idx];
                try {
                    const text = await extractArticleText(item.url, log, 10_000);
                    if (text && text.length > 200) {
                        await execute(`UPDATE system_articles SET content = ?, content_extracted_at = NOW(3) WHERE source_feed = ? AND external_id = ?`, [text.slice(0, 24_000), item.source_feed, item.external_id]);
                    }
                }
                catch (err) {
                    log.warn({ err: String(err), url: item.url }, "[system-scrape] body extract failed");
                }
            }
        });
        await Promise.all(workers);
        log.info({ count: items.length }, "[system-scrape] body extraction done");
    })().catch((err) => log.error({ err }, "[system-scrape] background extract crashed"));
}
// ---------------------------------------------------------------------------
// Feed error/success tracking
// ---------------------------------------------------------------------------
async function recordFeedError(db, feedKey, error) {
    await execute(`UPDATE system_feed_sources
     SET last_error = ?, error_count = error_count + 1, last_fetched_at = NOW(3)
     WHERE feed_key = ?`, [error.slice(0, 500), feedKey]);
}
async function recordFeedSuccess(db, feedKey, itemCount) {
    await execute(`UPDATE system_feed_sources
     SET last_fetched_at = NOW(3), last_item_count = ?, last_error = NULL, error_count = 0
     WHERE feed_key = ?`, [itemCount, feedKey]);
}
// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------
function stripHtml(html) {
    if (!html)
        return null;
    return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || null;
}
function decodeHtmlEntities(str) {
    return str
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}
function hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash |= 0;
    }
    return Math.abs(hash).toString(36);
}
function parseDate(str) {
    if (!str)
        return null;
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
}
function calcScore(publishedAt) {
    if (!publishedAt)
        return 50;
    const hoursOld = (Date.now() - publishedAt.getTime()) / 3_600_000;
    return Math.max(20, Math.min(100, Math.round(100 - hoursOld * 1.5)));
}
function normalizeRssUrl(url) {
    // Google News and some feeds return javascript: URLs or relative links. Only absolute http(s) links are stored: the web app
    // shows this as "Open original" and the article extractor fetches it.
    const raw = String(url ?? "").trim();
    return httpLinkOrNull(raw.startsWith("//") ? `https:${raw}` : raw) ?? "";
}
