import { miniMaxChatJson } from "../ai/minimax.js";
import { openAiChatJson } from "../ai/openai-trends.js";
import { stripArticleBoilerplate } from "./utils/text-cleaner.js";
/**
 * Cluster + analyze a batch of up to 5 raw items into 0..N structured trends.
 *
 * Why batching 5:
 *   - One AI call per 5 items = cost-efficient (Groq LLaMA-3.1-8b-instant is free-tier fast)
 *   - 5 items is enough that similar stories from different sources can cluster
 *   - Token-bounded: each item capped at ~2000 chars in the prompt
 *
 * Why asking the AI to cluster (not just summarize):
 *   - User said "I GIVE THE SYSTEM KEYWORDS, SYSTEM SCRAPS ALL THESE SOURCES, AI READS THE ARTICLES,
 *     GIVES US THE TREND AS OUTPUT" — cross-source dedup is the key value
 *   - AI naturally groups HN/Reddit/RSS items about the same story
 *   - cross_source_count = number of distinct source_types in source_indices
 */
/**
 * `stats` (optional) is mutated so the caller can tell "the model found no
 * trends" apart from "every AI call failed": { failedBatches, lastError }.
 */
export async function analyzeBatch(input, log, stats) {
    const { keywords, items } = input;
    if (items.length === 0)
        return [];
    // Build prompt payload — llama-3.3-70b-versatile has 128k context window,
    // so we send up to 8,000 chars per article (vs 2,000 with the 8B model).
    // 5 articles × 8,000 = 40,000 chars ≈ 50k tokens + system prompt ≈ 51k tokens — well within 128k.
    const itemsForPrompt = items.map((it, idx) => {
        const rawContent = it.content ?? "";
        const cleanContent = stripArticleBoilerplate(rawContent);
        return {
            index: idx,
            source_type: it.source_type,
            title: it.title.slice(0, 300),
            summary: (it.summary ?? "").slice(0, 500),
            // 8000 chars gives the AI substantial article text to work with
            content: cleanContent.slice(0, 8000),
            // Guard against malformed RSS where link is an object, not a string
            url: typeof it.url === "string" ? it.url : "",
            score: it.raw_score,
        };
    });
    const prompt = `You are a senior B2B market intelligence analyst. The user monitors these keywords across the web:
${JSON.stringify(keywords)}

You are given ${itemsForPrompt.length} raw items from Hacker News, Reddit, RSS feeds, Google News, and other sources.
Each item contains:
  - title: the article headline
  - summary: short RSS teaser (may be absent or generic)
  - content: FULL ARTICLE BODY scraped from the URL — THIS IS WHAT YOU READ. The title/summary are not enough.
  - source URL

YOUR PROCESS:
1. READ THE FULL "content" FIELD for every item. The title alone is never sufficient.
2. Identify items matching any keyword (loose semantic match).
3. Cluster items about the same story/announcement from different sources.
4. For each cluster, write a DETAILED trend with real specifics from the article content.

OUTPUT each trend with these exact fields:
  - trend_name: short label (max 80 chars, title-case)
  - summary: DETAILED — 3-6 sentences. Include: WHO announced it, WHAT the specific product/feature/funding is, WHAT EXACT NUMBERS were mentioned (revenue, users, funding amount, %, price, timeline), and WHY it matters for B2B. Do NOT write generic summaries like "AI adoption is accelerating."
  - why_trending: the ROOT CAUSE — regulatory change, competitor move, market shift, technology breakthrough? Include specific names/events.
  - sentiment: "positive" | "negative" | "neutral"
  - sentiment_score: -1.0 to +1.0
  - signal_score: 0-100 (100 = major event with specifics; 0 = vague, no real data)
  - entities: { companies: string[], people: string[], products: string[] }
  - source_indices: array of item indices in this cluster
  - matched_keywords: which keywords matched

RULES:
- A summary with NO specific numbers, product names, or company names is INVALID — write "INSUFFICIENT_DETAIL" as the summary.
- If an item is just a listicle, job posting, or vague opinion piece with no specifics, score it low.
- If multiple sources cover the same story, the signal_score should be higher.

INPUT ITEMS:
${JSON.stringify(itemsForPrompt, null, 2)}

Return ONLY valid JSON in this exact format:
{
  "trends": [
    {
      "trend_name": "...",
      "summary": "...",
      "why_trending": "...",
      "sentiment": "positive|negative|neutral",
      "sentiment_score": 0.0,
      "signal_score": 0,
      "entities": { "companies": [], "people": [], "products": [] },
      "source_indices": [],
      "matched_keywords": []
    }
  ]
}

If no items contain real detail, return { "trends": [] }. Do NOT fabricate specifics.`;
    try {
        // Use OpenAI for trend analysis. The MiniMax/Groq client is kept as a fallback
        // for the rare case where OPENAI_API_KEY is unset in this environment.
        const chatJson = process.env.OPENAI_API_KEY ? openAiChatJson : miniMaxChatJson;
        // 4000 completion tokens — enough for detailed summaries of 5 articles with multiple trend clusters
        const result = await chatJson({
            prompt,
            maxTokens: 4000,
            temperature: 0.2,
        });
        // Validate + clean each trend
        const trends = [];
        for (const t of result.trends ?? []) {
            if (!t.trend_name || !t.summary)
                continue;
            trends.push({
                trend_name: String(t.trend_name).slice(0, 200),
                summary: String(t.summary).slice(0, 2000),
                why_trending: String(t.why_trending ?? "").slice(0, 1000),
                sentiment: ["positive", "negative", "neutral"].includes(t.sentiment) ? t.sentiment : "neutral",
                sentiment_score: typeof t.sentiment_score === "number"
                    ? Math.max(-1, Math.min(1, t.sentiment_score))
                    : 0,
                signal_score: typeof t.signal_score === "number"
                    ? Math.max(0, Math.min(100, Math.round(t.signal_score)))
                    : 0,
                entities: {
                    companies: Array.isArray(t.entities?.companies) ? t.entities.companies.map(String).slice(0, 20) : [],
                    people: Array.isArray(t.entities?.people) ? t.entities.people.map(String).slice(0, 20) : [],
                    products: Array.isArray(t.entities?.products) ? t.entities.products.map(String).slice(0, 20) : [],
                },
                source_indices: Array.isArray(t.source_indices)
                    ? t.source_indices.filter((i) => typeof i === "number" && i >= 0 && i < items.length)
                    : [],
                matched_keywords: Array.isArray(t.matched_keywords)
                    ? t.matched_keywords.map(String).slice(0, 50)
                    : [],
            });
        }
        log.info({ items_in: items.length, trends_out: trends.length }, "[ai-analyzer] batch complete");
        return trends;
    }
    catch (err) {
        const e = err;
        // 413 = prompt too large for this batch — split in half and retry each half
        if (e._tokenLimit && items.length > 1) {
            const mid = Math.ceil(items.length / 2);
            log.warn({ batch_size: items.length, splitting: [mid, items.length - mid] }, "[ai-analyzer] splitting oversized batch");
            const [first, second] = [items.slice(0, mid), items.slice(mid)];
            const [r1, r2] = await Promise.all([
                analyzeBatch({ keywords, items: first }, log, stats),
                analyzeBatch({ keywords, items: second }, log, stats),
            ]);
            return [...r1, ...r2];
        }
        log.error({ err, items: items.length }, "[ai-analyzer] batch failed");
        if (stats) {
            stats.failedBatches = (stats.failedBatches ?? 0) + 1;
            stats.lastError = e.message ?? String(err);
        }
        return [];
    }
}
/** How many items per AI call — 5. MiniMax has large context, so 5×8000-char articles + prompt fits comfortably */
export const AI_BATCH_SIZE = 5;
