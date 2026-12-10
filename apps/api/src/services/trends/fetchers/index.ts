import { fetchHackerNews } from "./hacker-news.js";
import { fetchNewsApi } from "./news-api.js";
import { fetchGoogleTrends } from "./google-trends.js";
import { fetchPublicText } from "../../../lib/public-fetch.js";
import { httpLinkOrNull } from "../utils/safe-link.js";
import { parseFeedEntries } from "../utils/feed-xml.js";
/**
 * Universal fetcher dispatcher — dispatches to the appropriate typed fetcher.
 * Returns raw items only (no DB writes). The aggregation service is responsible
 * for keyword filtering, content extraction, AI analysis, and persistence.
 */
export async function runFetcherForSource(log, args) {
    let config;
    try {
        config = JSON.parse(args.source_config);
    }
    catch {
        return { items: [], error: "invalid source_config JSON" };
    }
    try {
        const kind = config.kind || args.source_type;
        switch (kind) {
            case "hacker_news":
                return { items: await fetchHackerNews(config, log) };
            case "reddit":
                return { items: await fetchReddit(config, log) };
            case "github_trending":
                return { items: await fetchGitHubTrending(config, log) };
            case "rss_feed":
                return { items: await fetchRssFeed(config, log) };
            case "keyword_monitor":
            case "industry_topic":
                return { items: await fetchNewsApi(config, log) };
            case "google_trends":
                return { items: await fetchGoogleTrends(config, log) };
            default:
                log.warn({ source_type: args.source_type, kind }, "[fetcher] unsupported source type");
                return { items: [], error: `unsupported source type: ${kind}` };
        }
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.error({ err, source_type: args.source_type }, "[fetcher] failed");
        return { items: [], error: msg };
    }
}
// ---------------------------------------------------------------------------
// Reddit fetcher
// ---------------------------------------------------------------------------
async function fetchReddit(config, log) {
    const subreddits = Array.isArray(config?.subreddits) && config.subreddits.length > 0
        ? config.subreddits
        : ["technology", "programming"];
    const maxItems = config.limit ?? 25;
    const items = [];
    for (const subreddit of subreddits) {
        try {
            // Use Reddit's RSS feed — the JSON API (/top.json) is rate-limited/403'd from server IPs.
            // RSS (.rss) returns valid Atom XML and is freely accessible.
            const url = `https://www.reddit.com/r/${subreddit}.rss`;
            const res = await fetch(url, {
                headers: { "User-Agent": "plutomis/1.0 (+https://plutomis.com)" },
                signal: AbortSignal.timeout(15_000),
            });
            if (!res.ok) {
                log.warn({ subreddit, status: res.status, url }, "[reddit] non-200 response — RSS may be blocked");
                continue;
            }
            const xml = await res.text();
            const parsedItems = extractRssItems(xml, maxItems);
            for (const item of parsedItems) {
                if (!item.title || !item.link)
                    continue;
                // Reddit RSS links are like: https://www.reddit.com/r/{sub}/comments/{id}/{slug}/
                // Extract the post ID from the URL for stable external_id
                const idMatch = item.link.match(/\/comments\/([a-z0-9]+)\//i);
                const postId = idMatch ? idMatch[1] : Buffer.from(item.link).toString("base64").slice(0, 16);
                const ageHours = item.pubDate ? getAgeHours(item.pubDate) : 0;
                // Score: Reddit RSS doesn't include upvote counts. Use freshness as proxy score.
                const rawScore = Math.max(20, Math.min(100, Math.round(100 - ageHours * 1.5)));
                items.push({
                    source_type: "reddit",
                    external_id: `reddit-${postId}`,
                    title: item.title.slice(0, 500),
                    summary: item.description?.slice(0, 500) ?? null,
                    url: httpLinkOrNull(item.link) ?? undefined,
                    // Reddit RSS <content> is self-post body or a teaser — include it for AI analysis
                    content: item.description?.slice(0, 8000) ?? undefined,
                    metadata: {
                        subreddit: `r/${subreddit}`,
                        // RSS doesn't expose author/score/comments — those require the JSON API
                        // We use freshness as a proxy for engagement signal
                        source: "rss",
                    },
                    raw_score: rawScore,
                });
            }
            log.info({ subreddit, fetched: parsedItems.length }, "[reddit] RSS parsed");
        }
        catch (err) {
            log.warn({ err, subreddit }, "[reddit] RSS fetch failed for subreddit");
        }
    }
    log.info({ count: items.length }, "[reddit] raw fetch complete");
    return items;
}
// ---------------------------------------------------------------------------
// GitHub Trending fetcher
// ---------------------------------------------------------------------------
async function fetchGitHubTrending(config, log) {
    const lang = config.language ? `/${config.language}` : "";
    const since = config.since ?? "daily";
    const items = [];
    try {
        const res = await fetch(`https://github.com/trending${lang}?since=${since}`, {
            headers: { "User-Agent": "plutomis/1.0" },
        });
        if (!res.ok) {
            log.warn({ status: res.status }, "[github-trending] non-200 response");
            return [];
        }
        const html = await res.text();
        const repoRegex = /<h2[^>]*>.*?<a href="\/([^"]+)"[^>]*>([^<]+)<\/a>.*?<span[^>]*class="[^"]*Box-sc[^"]*"[^>]*>([\d,]+)\s*stars/sg;
        let match;
        while ((match = repoRegex.exec(html)) !== null && items.length < 25) {
            const [/* full */ , fullPath, /* name */ , starsStr] = match;
            const stars = parseInt(starsStr.replace(/,/g, ""), 10) || 0;
            const [owner, repo] = fullPath.trim().split("/");
            if (!owner || !repo)
                continue;
            items.push({
                source_type: "github_trending",
                external_id: `github-${owner}-${repo}`,
                title: `${repo} — ${owner}`,
                summary: `GitHub trending: ${stars.toLocaleString()} stars in ${since}`,
                url: `https://github.com/${owner}/${repo}`,
                // GitHub README will be extracted by the URL extractor; no inline content here
                content: undefined,
                metadata: {
                    owner,
                    repo,
                    stars,
                    since,
                    language: config.language ?? null,
                },
                raw_score: stars,
            });
        }
    }
    catch (err) {
        log.warn({ err }, "[github-trending] fetch failed");
    }
    log.info({ count: items.length }, "[github-trending] raw fetch complete");
    return items;
}
// ---------------------------------------------------------------------------
// RSS Feed fetcher
// ---------------------------------------------------------------------------
async function fetchRssFeed(config, log) {
    const maxItems = config.max_items ?? 10;
    const items = [];
    try {
        // A workspace member types this address in: it is fetched only if it is public (lib/public-fetch.ts checks the address,
        // what the name resolves to and every redirect). An internal address gives an empty feed, never its contents.
        const res = await fetchPublicText(config.feed_url, {
            timeoutMs: 10_000,
            maxBytes: RSS_MAX_BYTES,
            maxRedirects: 5,
            accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5",
            userAgent: "plutomis/1.0 (+https://plutomis.com)",
            contentTypes: RSS_CONTENT_TYPES,
        });
        if (!res) {
            log.warn({ feed_url: config.feed_url }, "[rss] feed not fetched (not a public address, error status, not a feed, or timeout)");
            return [];
        }
        const xml = res.body;
        const rssItems = extractRssItems(xml, maxItems);
        for (const item of rssItems) {
            if (!item.title)
                continue;
            // only http(s) links are kept: the web app shows this as "Open original", and the article extractor fetches it.
            // The id still comes from the raw link so items already stored keep their ids.
            const link = httpLinkOrNull(item.link, res.finalUrl) ?? undefined;
            const externalId = `rss-${Buffer.from(item.guid || item.link || item.title || "").toString("base64").slice(0, 20)}`;
            const ageHours = item.pubDate ? getAgeHours(item.pubDate) : 0;
            const score = Math.max(0, Math.min(100, Math.round(100 - ageHours / 2)));
            items.push({
                source_type: "rss_feed",
                external_id: externalId,
                title: item.title,
                summary: item.description?.slice(0, 500),
                url: link,
                // RSS description is usually a teaser — full body comes from the URL extractor
                content: item.description?.slice(0, 4000),
                metadata: {
                    feed_url: config.feed_url,
                    pubDate: item.pubDate,
                    guid: item.guid,
                },
                raw_score: score,
            });
        }
    }
    catch (err) {
        log.warn({ err, feed_url: config.feed_url }, "[rss] fetch failed");
    }
    log.info({ count: items.length }, "[rss] raw fetch complete");
    return items;
}
const RSS_MAX_BYTES = 2_000_000;
/** Feeds come as RSS/Atom XML, but plenty of servers label them text/html or text/plain. Binary bodies are refused. */
const RSS_CONTENT_TYPES = /xml|rss|atom|text\/|^$/i;
// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------
/** Custom feeds and Reddit's Atom feeds: utils/feed-xml.ts (a real XML parser; the regular expressions here missed most feeds). */
function extractRssItems(xml, limit) {
    return parseFeedEntries(xml, limit);
}
function getAgeHours(pubDate) {
    try {
        return (Date.now() - new Date(pubDate).getTime()) / (1000 * 60 * 60);
    }
    catch {
        return 999;
    }
}
