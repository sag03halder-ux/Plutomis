/**
 * Phase 9.6 — System-level feed scrape cron.
 *
 * Runs twice daily (midnight & noon UTC).
 * Scrapes all 90 feeds from system_feed_sources in parallel.
 * New articles are upserted into system_articles.
 * Fresh articles (< 2h old) are queued for content extraction + AI analysis.
 *
 * BullMQ job type: "cron:system-scrape-feeds"
 */
import { query } from "@plutomis/db";
import { scrapeAllFeeds } from "../services/trends/system-feed-scraper.service.js";
export const CRON_SYSTEM_SCRAPE_FEEDS_JOB = "cron:system-scrape-feeds";
export async function cronSystemScrapeFeeds(job, log) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = job.data._db;
    log.info("[cron:system-scrape-feeds] starting");
    try {
        const result = await scrapeAllFeeds(db, log);
        log.info({
            total_fetched: result.total_fetched,
            total_new: result.total_new,
            feeds_scraped: result.feeds_scraped,
            feeds_failed: result.feeds_failed,
        }, "[cron:system-scrape-feeds] scrape complete");
        // Queue fresh new articles for content extraction + AI analysis
        if (result.total_new > 0) {
            await queueFreshArticlesForAnalysis(db, log);
        }
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.error({ err: msg }, "[cron:system-scrape-feeds] failed");
        throw err;
    }
}
/**
 * Find new/unprocessed articles and queue them for:
 * 1. Content extraction (fetch full article text from URL)
 * 2. AI analysis (trend scoring)
 */
async function queueFreshArticlesForAnalysis(db, log) {
    // Find articles that are fresh (< 6 hours old) and haven't been content-extracted yet
    const rows = await query(`SELECT source_feed, external_id, url, title, description
     FROM system_articles
     WHERE content_extracted_at IS NULL
       AND TIMESTAMPDIFF(HOUR, published_at, NOW()) <= 6
     ORDER BY raw_score DESC, published_at DESC
     LIMIT 200`, []);
    if (rows.length === 0) {
        log.info("[cron:system-scrape-feeds] no new articles need processing");
        return;
    }
    // Phase 9.7: wire into BullMQ queues for content extraction + AI analysis
    // For now, extraction and AI analysis happen inline during monitor query
    log.info({ fresh_articles: rows.length, note: "Phase 9.7: queue extraction/analysis jobs" }, "[cron:system-scrape-feeds] done");
}
