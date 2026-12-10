const NEWS_API_BASE = "https://newsapi.org/v2/everything";
const NEWS_API_KEY = process.env.NEWS_API_KEY || "";
/**
 * Fetches articles matching keywords via NewsAPI and returns them as raw items.
 * No DB writes — the aggregation service handles persistence and AI analysis.
 */
export async function fetchNewsApi(config, log) {
    if (!NEWS_API_KEY) {
        log.warn("[newsapi] NEWS_API_KEY not set — skipping fetch");
        return [];
    }
    const keywords = config.keywords.filter(Boolean);
    if (keywords.length === 0) {
        log.warn("[newsapi] no keywords configured");
        return [];
    }
    const query = keywords.join(" OR ");
    const language = config.language ?? "en";
    const maxItems = config.max_items ?? 25;
    const url = new URL(NEWS_API_BASE);
    url.searchParams.set("q", query);
    url.searchParams.set("language", language);
    url.searchParams.set("sortBy", "popularity");
    url.searchParams.set("pageSize", String(Math.min(maxItems, 50)));
    url.searchParams.set("apiKey", NEWS_API_KEY);
    try {
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) {
            const errText = await res.text().catch(() => "");
            log.warn({ status: res.status, err: errText }, "[newsapi] non-200 response");
            return [];
        }
        const json = (await res.json());
        if (json.status !== "ok" || !Array.isArray(json.articles)) {
            log.warn({ status: json.status }, "[newsapi] unexpected response status");
            return [];
        }
        const articles = (json.articles ?? []).slice(0, maxItems);
        return articles
            .filter((a) => a.title && a.url)
            .map((article) => {
            const publishedAt = article.publishedAt ? new Date(article.publishedAt) : new Date();
            const hoursOld = (Date.now() - publishedAt.getTime()) / 3_600_000;
            const recencyScore = Math.max(0, 100 - hoursOld * 2);
            return {
                source_type: config.kind,
                external_id: `newsapi-${Buffer.from(article.url ?? "").toString("base64url").slice(0, 32)}`,
                title: (article.title ?? "").slice(0, 500),
                summary: article.description?.slice(0, 1000) ?? null,
                url: article.url,
                // NewsAPI gives us a content field (up to ~200 chars of preview).
                // The article extractor will fetch the full body.
                content: article.content?.slice(0, 4000) ?? article.description?.slice(0, 4000) ?? undefined,
                metadata: {
                    source: article.source?.name ?? "News",
                    author: article.author ?? undefined,
                    publishedAt: article.publishedAt,
                    keywords,
                },
                raw_score: Math.round((recencyScore + 60) / 2),
            };
        });
    }
    catch (err) {
        log.error({ err }, "[newsapi] fetch failed");
        return [];
    }
}
