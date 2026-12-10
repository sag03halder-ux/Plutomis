const HN_STORIES_URL = "https://hacker-news.firebaseio.com/v0/topstories.json";
const HN_ITEM = (id) => `https://hacker-news.firebaseio.com/v0/item/${id}.json`;
/**
 * Fetches top HN stories and returns them as raw items (no DB writes).
 * The aggregation service is responsible for persistence and AI analysis.
 */
export async function fetchHackerNews(config, log) {
    const minScore = config.min_score ?? 50;
    const limit = config.limit ?? 25;
    let topIds;
    try {
        topIds = (await (await fetch(HN_STORIES_URL)).json());
    }
    catch (err) {
        log.error({ err }, "[hacker-news] Failed to fetch story IDs");
        throw err;
    }
    const idsToFetch = topIds.slice(0, limit);
    const results = await Promise.allSettled(idsToFetch.map((id) => fetch(HN_ITEM(id)).then((r) => r.json()).catch(() => null)));
    const items = [];
    for (const result of results) {
        if (result.status !== "fulfilled" || !result.value)
            continue;
        const it = result.value;
        const score = typeof it.score === "number" ? it.score : 0;
        if (score < minScore)
            continue;
        const title = typeof it.title === "string" ? it.title : "(untitled)";
        const externalId = `hn-${String(it.id)}`;
        const summary = typeof it.text === "string" && it.text.length > 0 ? it.text.slice(0, 500) : null;
        const url = typeof it.url === "string" ? it.url : `https://news.ycombinator.com/item?id=${String(it.id)}`;
        items.push({
            source_type: "hacker_news",
            external_id: externalId,
            title,
            summary,
            url,
            // HN API returns the full post text in `text` — keep that as content
            content: typeof it.text === "string" ? it.text.slice(0, 8000) : undefined,
            // Author + descendants (comment count) act as a soft engagement signal
            metadata: {
                author: typeof it.by === "string" ? it.by : undefined,
                score,
                descendants: typeof it.descendants === "number" ? it.descendants : undefined,
            },
            raw_score: score,
        });
    }
    log.info({ fetched: items.length, scanned: idsToFetch.length }, "[hacker-news] raw fetch complete");
    return items;
}
