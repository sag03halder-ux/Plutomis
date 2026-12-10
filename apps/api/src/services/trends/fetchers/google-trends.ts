const NEWS_API_BASE = "https://newsapi.org/v2/everything";
const NEWS_API_KEY = process.env.NEWS_API_KEY || "";
const GDELT_BASE = "https://api.gdeltproject.org/api/v2/doc/doc";
/**
 * Fetches trending articles for a monitor.
 * Priority:
 *   1. NewsAPI (if key set + keywords provided) — targeted, keyword-matched results
 *   2. GDELT (free, no key) — generic trending articles
 *   3. Google News RSS per country — broad coverage
 */
export async function fetchGoogleTrends(config, log) {
    const countries = config.countries ?? ["US"];
    const limit = config.limit ?? 25;
    const keywords = config.keywords ?? [];
    // ── 1. NewsAPI (primary when key + keywords are available) ──────────────
    if (NEWS_API_KEY && keywords.length > 0) {
        try {
            const query = keywords.join(" OR ");
            const url = new URL(NEWS_API_BASE);
            url.searchParams.set("q", query);
            url.searchParams.set("language", "en");
            url.searchParams.set("sortBy", "popularity");
            url.searchParams.set("pageSize", String(Math.min(limit, 50)));
            url.searchParams.set("apiKey", NEWS_API_KEY);
            const res = await fetch(url.toString(), { signal: AbortSignal.timeout(15_000) });
            if (res.ok) {
                const json = (await res.json());
                if (json.status === "ok" && Array.isArray(json.articles)) {
                    const items = json.articles
                        .filter((a) => a.title && a.url)
                        .slice(0, limit)
                        .map((article) => {
                        const publishedAt = article.publishedAt ? new Date(article.publishedAt) : new Date();
                        const hoursOld = (Date.now() - publishedAt.getTime()) / 3_600_000;
                        const recencyScore = Math.max(0, 100 - hoursOld * 2);
                        return {
                            source_type: "google_trends",
                            external_id: `newsapi-gt-${Buffer.from(article.url ?? "").toString("base64url").slice(0, 32)}`,
                            title: (article.title ?? "").slice(0, 500),
                            summary: article.description?.slice(0, 1000) ?? null,
                            url: article.url,
                            content: undefined,
                            metadata: {
                                source: article.source?.name ?? "NewsAPI",
                                publishedAt: article.publishedAt,
                                via: "newsapi",
                            },
                            raw_score: Math.round((recencyScore + 60) / 2),
                        };
                    });
                    log.info({ count: items.length, via: "newsapi" }, "[google-trends] NewsAPI fetch complete");
                    return items;
                }
            }
        }
        catch (err) {
            log.warn({ err }, "[google-trends] NewsAPI primary fetch failed");
        }
    }
    // ── 2. GDELT fallback ────────────────────────────────────────────────────
    for (const country of countries.slice(0, 3)) {
        try {
            const url = `${GDELT_BASE}?format=json&mode=artlist&sort=HybridRel&maxrows=${limit}&sourcecountry=${country}&category=${config.category ?? 0}`;
            const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
            if (!res.ok) {
                log.warn({ country, status: res.status }, "[google-trends] GDELT non-200");
                continue;
            }
            const json = (await res.json());
            const articles = (json.articles ?? []).slice(0, limit);
            if (articles.length === 0)
                continue;
            const items = articles
                .filter((a) => a.title && a.language === "English")
                .map((article) => {
                const seenDate = article.seendate ? new Date(article.seendate) : new Date();
                const hoursOld = (Date.now() - seenDate.getTime()) / 3_600_000;
                const score = Math.max(40, Math.min(100, Math.round(100 - hoursOld * 1.5)));
                return {
                    source_type: "google_trends",
                    external_id: `gdelt-gt-${Buffer.from(article.url ?? "").toString("base64url").slice(0, 32)}`,
                    title: article.title.slice(0, 500),
                    summary: `Trending in ${country} via GDELT. Source: ${article.domain ?? "GDELT"}`,
                    url: article.url,
                    content: undefined,
                    metadata: { country, domain: article.domain, seenDate: article.seendate, via: "gdelt" },
                    raw_score: score,
                };
            });
            log.info({ country, count: items.length, via: "gdelt" }, "[google-trends] GDELT fetch complete");
            return items;
        }
        catch (err) {
            log.warn({ err, country }, "[google-trends] GDELT fetch failed");
        }
    }
    // ── 3. Google News RSS fallback ───────────────────────────────────────────
    for (const country of countries.slice(0, 2)) {
        const rssUrl = `https://news.google.com/rss/search?q=trending&hl=en-${country}&gl=${country}&ceid=${country}:en`;
        try {
            const res = await fetch(rssUrl, {
                headers: { "User-Agent": "plutomis/1.0" },
                signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok)
                continue;
            const xml = await res.text();
            const rssItems = extractRssItems(xml).slice(0, limit);
            if (rssItems.length === 0)
                continue;
            const items = rssItems
                .filter((item) => item.title)
                .map((item) => ({
                source_type: "google_trends",
                external_id: `ggnews-gt-${Buffer.from(item.link ?? "").toString("base64url").slice(0, 32)}`,
                title: item.title.slice(0, 500),
                summary: `Google News trending — ${country}`,
                url: item.link,
                content: undefined,
                metadata: { country, via: "google-news-rss" },
                raw_score: 60,
            }));
            log.info({ country, count: items.length, via: "google-news-rss" }, "[google-trends] RSS fallback complete");
            return items;
        }
        catch (err) {
            log.warn({ err, country }, "[google-trends] RSS fallback failed");
        }
    }
    log.warn("[google-trends] all sources exhausted — returning empty");
    return [];
}
// ---------------------------------------------------------------------------
// Minimal RSS XML parser
// ---------------------------------------------------------------------------
function extractRssItems(xml) {
    const items = [];
    const itemRegex = /<item[^>]*>([\s\S]*?)<\/item>/gi;
    let match;
    while ((match = itemRegex.exec(xml)) !== null) {
        const item = match[1];
        const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(item);
        const linkMatch = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(item);
        if (titleMatch) {
            items.push({
                title: decodeHtmlEntities(titleMatch[1].trim()),
                link: linkMatch ? decodeHtmlEntities(linkMatch[1].trim()) : undefined,
            });
        }
    }
    return items;
}
function decodeHtmlEntities(str) {
    return str
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}
