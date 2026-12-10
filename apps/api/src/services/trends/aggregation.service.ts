import { randomUUID, createHash } from "node:crypto";
import { execute, query } from "@plutomis/db";
import { runFetcherForSource } from "./fetchers/index.js";
import { extractArticleText } from "./article-extractor.service.js";
import { analyzeBatch, AI_BATCH_SIZE } from "./ai-trend-analyzer.service.js";
import { reserveCredits, surfaceExhaustedOnce, withUsageScope } from "../ai-credits/meter.js";
import { FEED_CATALOG } from "./feed-catalog-system.js";
import { stripArticleBoilerplate } from "./utils/text-cleaner.js";
import { keywordMatcher } from "./utils/keyword-match.js";
import { getWorkspaceKeywords } from "../shared-keywords.service.js";
// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Run the full pipeline for one monitor:
 *   1. Query system_articles (global scraped pool) for the relevant feed keys
 *   2. Fall back to live scraping for built-in sources not in system_articles
 *      (reddit, github_trending, google_trends — real-time APIs)
 *   3. Filter by user keywords (every word of a keyword, as whole words, in title + summary)
 *   4. Extract full article text where missing (URL → body)
 *   5. Batch items into groups of 5, send each to AI analyzer
 *   6. Persist AI-analyzed trends into `trending_topics` (per workspace)
 *
 * Returns counts for cron reporting.
 */
/** The batches of one monitor's check, in order (a helper so the whole check can run inside one usage scope). */
/**
 * The AI reads the items in batches and names each trend's sources by their position INSIDE the batch (0..4). The caller looks them up in the
 * whole `matched` list, so every batch's positions are shifted by where the batch starts. Without the shift (until 2026-11-20) every trend from
 * the second batch on got the title, link and article text of an item from the first batch: "Altar Archive: A Voice Recording Becomes a
 * Memorial Card" carried a summary about ChatGPT Ads, and the post was written about the summary.
 */
export async function analyzeInBatches(keywords: any, matched: any[], log: any, aiStats: any): Promise<{ trends: any[]; batches: number }> {
    const trends: any[] = [];
    let batches = 0;
    for (let i = 0; i < matched.length; i += AI_BATCH_SIZE) {
        batches++;
        const batch = await analyzeBatch({ keywords, items: matched.slice(i, i + AI_BATCH_SIZE) }, log, aiStats);
        for (const t of batch) trends.push({ ...t, source_indices: (t.source_indices ?? []).map((idx: number) => idx + i) });
    }
    return { trends, batches };
}
export async function runAggregationForMonitor(db, log, monitor) {
    // the workspace's ONE keyword list, read for this run (the monitor's own `keywords` column is no longer read)
    const keywords = await getWorkspaceKeywords({ query }, monitor.workspace_id);
    const sources = safeJsonParse(monitor.sources, []);
    const customFeeds = safeJsonParse(monitor.custom_rss_feeds ?? "[]", []);
    if (keywords.length === 0) {
        return { fetched: 0, matched: 0, analyzed: 0, persisted: 0, error: "no keywords configured" };
    }
    log.info({ monitor_id: monitor.id, sources: sources.length, customFeeds: customFeeds.length, keywords: keywords.length }, "[aggregation] starting");
    // -------------------------------------------------------------------------
    // Step 1: Resolve which feed catalog keys this monitor should query
    // -------------------------------------------------------------------------
    /**
     * Determine which system_articles feed keys to query.
     * - Empty sources  → monitor ALL 89 catalog feeds (default in UI)
     * - ["feed:xxx"]   → just those specific catalog keys
     * - ["techcrunch"] → catalog keys without "feed:" prefix
     */
    const catalogFeedKeys = resolveCatalogFeedKeys(sources);
    // Built-in types that need live fetching (not stored in system_articles)
    const liveSourceTypes = sources.length === 0
        ? ["reddit", "github_trending", "google_trends"] // "monitor all" → include live sources too
        : sources.filter(s => !catalogFeedKeys.includes(s) && !s.startsWith("feed:"));
    // -------------------------------------------------------------------------
    // Step 2: Fetch articles from system_articles (global pool)
    // -------------------------------------------------------------------------
    let allItems = [];
    if (catalogFeedKeys.length > 0) {
        const catalogArticles = await querySystemArticles(db, catalogFeedKeys, monitor.trend_age_limit_hours, log);
        allItems.push(...catalogArticles);
        log.info({ monitor_id: monitor.id, from_system_articles: catalogArticles.length }, "[aggregation] system_articles query done");
    }
    // -------------------------------------------------------------------------
    // Step 3: Live scrape for built-in sources (reddit, github, google_trends)
    // -------------------------------------------------------------------------
    if (liveSourceTypes.length > 0) {
        const liveResults = await Promise.allSettled(liveSourceTypes.map(async (sourceType) => {
            if (sourceType === "google_trends") {
                return runFetcherForSource(log, {
                    source_type: sourceType,
                    source_config: JSON.stringify({ kind: sourceType, max_items: 25, keywords }),
                });
            }
            else {
                return runFetcherForSource(log, {
                    source_type: sourceType,
                    source_config: JSON.stringify({ kind: sourceType, max_items: 25 }),
                });
            }
        }));
        for (let i = 0; i < liveSourceTypes.length; i++) {
            const result = liveResults[i];
            if (result.status === "fulfilled") {
                allItems.push(...result.value.items);
            }
            else {
                log.warn({ err: String(result.reason), source: liveSourceTypes[i] }, "[aggregation] live source failed");
            }
        }
    }
    // -------------------------------------------------------------------------
    // Step 4: Fetch custom RSS feeds (user-provided, not in system_articles)
    // -------------------------------------------------------------------------
    if (customFeeds.length > 0) {
        const customResults = await Promise.allSettled(customFeeds.map((feed) => runFetcherForSource(log, {
            source_type: "rss_feed",
            source_config: JSON.stringify({ kind: "rss_feed", feed_url: feed.url, max_items: 25 }),
        })));
        for (const result of customResults) {
            if (result.status === "fulfilled") {
                allItems.push(...result.value.items);
            }
        }
    }
    log.info({ monitor_id: monitor.id, total_fetched: allItems.length }, "[aggregation] all sources collected");
    // -------------------------------------------------------------------------
    // Step 5: Deduplicate by source:external_id
    // -------------------------------------------------------------------------
    const seen = new Set();
    const deduped = allItems.filter((it) => {
        const key = `${it.source_type}:${it.external_id}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
    // -------------------------------------------------------------------------
    // Step 6: Keyword filter
    // -------------------------------------------------------------------------
    // Whole words, every word of a keyword, in any order (utils/keyword-match.ts says why).
    const matchKeywords = keywordMatcher(keywords);
    const matched = [];
    for (const item of deduped) {
        if (matched.length >= monitor.max_items_per_run)
            break;
        const kwHit = matchKeywords(`${item.title} ${item.summary ?? ""}`);
        if (kwHit.length === 0)
            continue;
        matched.push(item);
    }
    log.info({ monitor_id: monitor.id, fetched: deduped.length, matched: matched.length }, "[aggregation] keyword filter done");
    if (matched.length < monitor.min_item_count) {
        await execute(`UPDATE trend_monitors SET last_run_at = NOW(3), last_run_items_analyzed = ?, last_run_trends_persisted = 0, last_error = ? WHERE id = ?`, [matched.length, `below min_item_count (${monitor.min_item_count})`, monitor.id]);
        return { fetched: deduped.length, matched: matched.length, analyzed: 0, persisted: 0 };
    }
    // -------------------------------------------------------------------------
    // Step 7: Extract article text where missing
    // -------------------------------------------------------------------------
    await extractMissingContent(matched, log, 8);
    // -------------------------------------------------------------------------
    // Step 8: AI batch analysis
    // -------------------------------------------------------------------------
    const allAnalyzedTrends = [];
    const aiStats = { failedBatches: 0, lastError: null };
    let totalBatches = 0;
    // AI credits (off unless switched on): one check of one monitor is one charge. With none left in enforce mode the check pauses and the owners are told once.
    const credit = await reserveCredits({ workspaceId: monitor.workspace_id, action: "content.trend_scan", idempotencyKey: `trend-scan:${monitor.id}:${monitor.last_run_at ? new Date(monitor.last_run_at).getTime() : "first"}`, entity: { type: "trend_monitor", id: String(monitor.id) } }, { log });
    if (credit.blocked) {
        await surfaceExhaustedOnce(monitor.workspace_id, "Trend checks", log);
        await execute(`UPDATE trend_monitors SET last_run_at = NOW(3), last_run_items_analyzed = 0, last_run_trends_persisted = 0, last_error = ? WHERE id = ?`, ["paused: AI credits used up", monitor.id]);
        return { fetched: deduped.length, matched: matched.length, analyzed: 0, persisted: 0 };
    }
    const toAnalyze = matched;
    const analyzed = await withUsageScope(credit, { workspaceId: monitor.workspace_id, action: "content.trend_scan" }, () => analyzeInBatches(keywords, toAnalyze, log, aiStats));
    allAnalyzedTrends.push(...analyzed.trends);
    totalBatches = analyzed.batches;
    if (matched.length > 0 && aiStats.failedBatches >= totalBatches)
        await credit.refund("The check did not complete");
    log.info({ monitor_id: monitor.id, analyzed: allAnalyzedTrends.length }, "[aggregation] AI analysis done");
    // -------------------------------------------------------------------------
    // Step 9: Persist to trending_topics (per workspace)
    // -------------------------------------------------------------------------
    let persisted = 0;
    const expiresAt = new Date(Date.now() + monitor.trend_age_limit_hours * 60 * 60 * 1000);
    for (const trend of allAnalyzedTrends) {
        if (trend.signal_score < monitor.min_signal_score)
            continue;
        const clusterItems = trend.source_indices.map((idx) => matched[idx]).filter(Boolean);
        if (clusterItems.length === 0)
            continue;
        const crossSourceCount = new Set(clusterItems.map((it) => it.source_type)).size;
        clusterItems.sort((a, b) => b.raw_score - a.raw_score);
        const primary = clusterItems[0];
        const clusterMeta = clusterItems.map((it) => ({
            source_type: it.source_type,
            external_id: it.external_id,
            url: it.url,
        }));
        // Idempotent: INSERT or UPDATE if same (workspace_id, source_id, source_external_id) already exists.
        // source_id = monitor.id, so this index = (workspace, monitor, article).
        // Re-runs refresh the AI analysis + set status to 'active' if it was expired/dismissed.
        const topicId = randomUUID();
        // topic_key is a stable identifier used to dedupe and identify the trend across runs.
        // Schema marks topic_key NOT NULL with no default, so we must always provide it.
        const topicKey = `${monitor.workspace_id}:${monitor.id}:${primary.source_type}:${primary.external_id}`;
        await execute(`INSERT INTO trending_topics
         (id, workspace_id, monitor_id, source_id, topic_key, topic_title, ai_trend_name,
          topic_summary, ai_summary, ai_why_trending, ai_sentiment, ai_sentiment_score,
          ai_signal_score, ai_entities, ai_analyzed_at, cross_source_count, cluster_external_ids,
          source_url, source_external_id, category, matched_keywords, keywords,
          trending_score, first_seen_at, expires_at, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), ?, 'active', NOW(3))
       ON DUPLICATE KEY UPDATE
         topic_title    = VALUES(topic_title),
         ai_trend_name  = VALUES(ai_trend_name),
         ai_summary     = VALUES(ai_summary),
         ai_why_trending = VALUES(ai_why_trending),
         ai_sentiment   = VALUES(ai_sentiment),
         ai_sentiment_score = VALUES(ai_sentiment_score),
         ai_signal_score = VALUES(ai_signal_score),
         ai_entities   = VALUES(ai_entities),
         ai_analyzed_at = NOW(3),
         cross_source_count = VALUES(cross_source_count),
         cluster_external_ids = VALUES(cluster_external_ids),
         matched_keywords = VALUES(matched_keywords),
         trending_score  = VALUES(trending_score),
         expires_at     = VALUES(expires_at),
         status         = IF(status IN ('expired','dismissed'), 'active', status)`, [
            topicId,
            monitor.workspace_id,
            monitor.id,
            monitor.id,
            topicKey,
            primary.title.slice(0, 500),
            trend.trend_name,
            // Store the EXTRACTED article body (not the RSS teaser) so the UI shows real content
            // Strip boilerplate so nav menus/social links don't pollute the stored summary
            stripArticleBoilerplate(primary.content ?? primary.summary ?? "").slice(0, 5000) || null,
            trend.summary?.slice(0, 5000) ?? null,
            trend.why_trending,
            trend.sentiment,
            trend.sentiment_score,
            trend.signal_score,
            JSON.stringify(trend.entities),
            crossSourceCount,
            JSON.stringify(clusterMeta),
            primary.url ?? null,
            primary.external_id,
            primary.source_type,
            JSON.stringify(trend.matched_keywords),
            JSON.stringify(keywords),
            trend.signal_score,
            expiresAt,
        ]);
        persisted++;
    }
    // Surface AI failures: "0 trends" because the model found none is normal,
    // "0 trends" because every AI call threw is an outage and must be visible.
    const runError = aiStats.failedBatches > 0
        ? `AI analysis failed for ${aiStats.failedBatches} of ${totalBatches} batches: ${String(aiStats.lastError ?? "unknown error").slice(0, 300)}`
        : null;
    await execute(`UPDATE trend_monitors SET last_run_at = NOW(3), last_run_items_analyzed = ?, last_run_trends_persisted = ?, last_error = ? WHERE id = ?`, [matched.length, persisted, runError, monitor.id]);
    log.info({ monitor_id: monitor.id, fetched: deduped.length, matched: matched.length, persisted }, "[aggregation] complete");
    return { fetched: deduped.length, matched: matched.length, analyzed: allAnalyzedTrends.length, persisted };
}
// ---------------------------------------------------------------------------
// Query system_articles (global scraped pool — Phase 9.6)
// ---------------------------------------------------------------------------
async function querySystemArticles(db, feedKeys, ageLimitHours, log) {
    if (feedKeys.length === 0)
        return [];
    const placeholders = feedKeys.map(() => "?").join(", ");
    const rows = await query(`SELECT
       source_feed,
       external_id,
       title,
       description,
       url,
       content,
       author,
       published_at,
       raw_score,
       feed_label
     FROM system_articles
     WHERE source_feed IN (${placeholders})
       AND published_at >= DATE_SUB(NOW(), INTERVAL ? HOUR)
     ORDER BY raw_score DESC, published_at DESC
     LIMIT 500`, [...feedKeys, ageLimitHours]);
    return rows.map((r) => ({
        source_type: r.source_feed,
        external_id: r.external_id,
        title: r.title,
        summary: r.description ?? null,
        url: r.url ?? undefined,
        content: r.content ?? undefined,
        metadata: { feed_label: r.feed_label },
        raw_score: r.raw_score,
    }));
}
// ---------------------------------------------------------------------------
// Resolve which FEED_CATALOG keys a sources array maps to
// ---------------------------------------------------------------------------
/**
 * Converts the monitor's `sources` field (feed catalog keys or built-in type names)
 * into a list of FEED_CATALOG keys for the system_articles query.
 *
 * Handles:
 *   []                    → all FEED_CATALOG keys
 *   ["feed:xxx"]         → strip "feed:" prefix, keep "xxx"
 *   ["mit_tech_review"]  → catalog key directly
 *   ["hacker_news"]      → NOT a catalog key → excluded (live scraped)
 *   ["reddit"]           → NOT a catalog key → excluded (live scraped)
 */
function resolveCatalogFeedKeys(sources) {
    if (sources.length === 0) {
        // Monitor all 89 feeds
        return Object.keys(FEED_CATALOG);
    }
    const keys = [];
    for (const s of sources) {
        // "feed:techcrunch" → "techcrunch"
        const stripped = s.startsWith("feed:") ? s.slice(5) : s;
        // Only include if it's a real catalog key (not a built-in type like "reddit")
        if (stripped in FEED_CATALOG) {
            keys.push(stripped);
        }
        // else: built-in type like "reddit" or "hacker_news" → live-scraped, skip here
    }
    return keys;
}
// ---------------------------------------------------------------------------
// Extract article content (concurrent)
// ---------------------------------------------------------------------------
async function extractMissingContent(items, log, concurrency) {
    // Extract when content is missing OR when the RSS-supplied content is just a teaser (<500 chars).
    // Many feeds (dev.to, hashnode, substack) put the full body in the article URL but only a 1-line
    // teaser in the RSS <description>. We need the AI to read the actual article.
    const needExtraction = items.filter((it) => it.url && (!it.content || it.content.length < 500));
    if (needExtraction.length === 0)
        return;
    log.info({ count: needExtraction.length }, "[aggregation] extracting article content");
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, needExtraction.length) }, async () => {
        while (cursor < needExtraction.length) {
            const idx = cursor++;
            const item = needExtraction[idx];
            try {
                const text = await extractArticleText(item.url, log, 10_000);
                if (text && text.length > 200) {
                    item.content = text;
                    // Persist the extracted body so future runs don't have to re-scrape
                    try {
                        await execute(`UPDATE system_articles SET content = ?, content_extracted_at = NOW(3)
                 WHERE url = ? AND (content IS NULL OR LENGTH(content) < 500)
                 LIMIT 1`, [text.slice(0, 24_000), item.url]);
                    }
                    catch {
                        // ignore — system_articles may not have this URL
                    }
                }
            }
            catch (err) {
                log.warn({ err, url: item.url }, "[aggregation] extraction failed");
            }
        }
    });
    await Promise.all(workers);
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function safeJsonParse(str, fallback) {
    try {
        return JSON.parse(str);
    }
    catch {
        return fallback;
    }
}
// ---------------------------------------------------------------------------
// Cron entry point — runs every 12h, walks all enabled monitors
// ---------------------------------------------------------------------------
export async function runCronAggregation(db, log) {
    const monitors = await db.query(`SELECT * FROM trend_monitors WHERE enabled = 1`);
    const rows = monitors[0];
    const now = Date.now();
    let ran = 0;
    let skipped = 0;
    for (const monitor of rows) {
        const intervalMs = (monitor.fetch_interval_hours ?? 12) * 60 * 60 * 1000;
        const lastRunMs = monitor.last_run_at ? new Date(monitor.last_run_at).getTime() : 0;
        if (lastRunMs > 0 && now - lastRunMs < intervalMs) {
            skipped++;
            continue;
        }
        try {
            await runAggregationForMonitor(db, log, monitor);
            ran++;
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            log.error({ err, monitor_id: monitor.id }, "[cron:trend-aggregation] monitor failed");
            await execute(`UPDATE trend_monitors SET last_run_at = NOW(3), last_error = ? WHERE id = ?`, [msg.slice(0, 1000), monitor.id]);
        }
    }
    log.info({ monitors_scanned: rows.length, ran, skipped }, "[cron:trend-aggregation] done");
    return { monitors_scanned: rows.length, ran, skipped };
}
