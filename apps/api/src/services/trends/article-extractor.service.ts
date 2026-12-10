/**
 * Extracts the readable text body of an article from a URL.
 *
 * Strategy:
 *   1. Fetch HTML with a browser-like User-Agent
 *   2. Score candidate <article> / <main> / .post-content / etc. blocks
 *      by their text-to-HTML ratio
 *   3. Pick the highest-scoring block
 *   4. Strip scripts/styles/nav/footer/ads, then collapse whitespace
 *
 * Special-cased:
 *   - GitHub README URLs → /raw/ endpoint (markdown is much cleaner)
 *   - Reddit URLs → /r/<sub>/comments/<id>/.json (full self-post + top comments)
 *
 * No external dependencies — works inside our existing Node runtime.
 *
 * Every fetch goes through lib/public-fetch.ts: the URLs come from RSS items (custom feeds typed in by a workspace member,
 * and third-party feeds), so they may point at internal services. Only public addresses are read, each redirect is checked
 * again, and the body is capped.
 */
import { fetchPublicText } from "../../lib/public-fetch.js";
const MAX_TEXT_LENGTH = 12_000; // hard cap before sending to AI
const MAX_FETCH_BYTES = 2_000_000; // raw body cap per page (the text is cut to MAX_TEXT_LENGTH afterwards)
/** Text bodies only; images, PDFs and other binaries are skipped. */
const TEXT_TYPES = /text\/|xml|json|^$/i;
const NEGATIVE_TAGS = new Set([
    "script", "style", "noscript", "nav", "header", "footer", "aside",
    "form", "button", "iframe", "svg", "canvas", "video", "audio",
    "figure", "figcaption", "picture", "link", "meta",
]);
const NEGATIVE_CLASS_PATTERNS = [
    /\bad\b/i, /\bads?\b/i, /\bsidebar\b/i, /\bnav(igation)?\b/i,
    /\bfooter\b/i, /\bheader\b/i, /\bmenu\b/i, /\bcomment(s|-list)?\b/i,
    /\bshare\b/i, /\bsubscribe\b/i, /\bnewsletter\b/i, /\bpromo(tion)?\b/i,
    /\bbanner\b/i, /\bcookie\b/i, /\bpopup\b/i, /\bmodal\b/i,
    /\brelated\b/i, /\brecommend(ed|ation)?\b/i,
];
const POSITIVE_SELECTORS = [
    "article",
    "main article",
    "main",
    "[role=main]",
    ".post-content",
    ".article-body",
    ".article-content",
    ".entry-content",
    ".content-body",
    "#content",
    "#main",
];
/** Cheap attribute extractor for class/id */
function getAttr(tag, attr) {
    const m = new RegExp(`${attr}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
    return m?.[1] ?? "";
}
function hasNegativeClass(classes) {
    return NEGATIVE_CLASS_PATTERNS.some((p) => p.test(classes));
}
function stripTags(html) {
    // Remove script/style/noscript blocks (including content)
    let s = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
    // Remove all remaining tags
    s = s.replace(/<[^>]+>/g, " ");
    // Decode entities
    s = decodeHtmlEntities(s);
    return s;
}
function decodeHtmlEntities(s) {
    return s
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}
function collapseWhitespace(s) {
    return s
        .replace(/[ \t\f\v]+/g, " ")
        .replace(/\s*\n\s*/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
/**
 * Score a substring of HTML: ratio of visible text to total length.
 * Higher = more article-like.
 */
function scoreBlock(html) {
    const text = stripTags(html).replace(/\s+/g, " ");
    if (text.length < 100)
        return 0; // too short to be useful
    const ratio = text.length / html.length;
    // Bonus for paragraph density
    const pCount = (html.match(/<p\b/gi) ?? []).length;
    return ratio + pCount * 0.01;
}
function findArticleBlock(html) {
    for (const selector of POSITIVE_SELECTORS) {
        // Convert simple selectors to regex. Supports tag, [attr=val], .class, #id
        let pattern = selector
            .replace(/\[(\w+)=(\w+)\]/g, '<$1="?$2"?[^>]*>')
            .replace(/^\./, '<[^>]*class="[^"]*')
            .replace(/#/, '<[^>]*id="');
        if (selector.startsWith(".") || selector.startsWith("#")) {
            pattern += '[^"]*"[^>]*>[\\s\\S]*?</\\w+>';
        }
        else {
            pattern = `<${pattern.replace(/[a-z-]+/g, (m) => `\\b${m}\\b`)}\\b[^>]*>[\\s\\S]*?</\\w+>`;
        }
        const re = new RegExp(pattern, "i");
        const m = re.exec(html);
        if (m) {
            const block = m[0];
            const score = scoreBlock(block);
            if (score > 0.3) {
                // Strip nested negative tags
                let clean = block;
                for (const tag of NEGATIVE_TAGS) {
                    clean = clean.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "gi"), " ");
                }
                // Strip elements with negative classes
                clean = clean.replace(/<(\w+)\b[^>]*class="([^"]*)"[^>]*>[\s\S]*?<\/\1>/gi, (full, _t, classes) => {
                    return hasNegativeClass(classes) ? " " : full;
                });
                return clean;
            }
        }
    }
    // Fallback: try <body>
    const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
    return bodyMatch ? bodyMatch[1] : html;
}
/**
 * Extract article text from any URL.
 * Returns null on failure (caller should fall back to title + summary).
 */
export async function extractArticleText(url, log, timeoutMs = 8000) {
    if (!url)
        return null;
    // GitHub README → use raw markdown
    if (isGitHubReadmeUrl(url)) {
        return extractGitHubReadme(url, log, timeoutMs);
    }
    // Reddit thread → use JSON API for full self-post + top comments
    if (isRedditThreadUrl(url)) {
        return extractRedditThread(url, log, timeoutMs);
    }
    // Generic HTML extraction
    try {
        const res = await fetchPublicText(url, {
            timeoutMs,
            maxBytes: MAX_FETCH_BYTES,
            maxRedirects: 5,
            userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            contentTypes: TEXT_TYPES,
        });
        if (!res) {
            log.warn({ url }, "[extractor] not fetched (not a public address, error status, not text, or timeout)");
            return null;
        }
        const contentType = res.contentType;
        if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
            // Not HTML — return raw text if it's small
            const text = res.body;
            return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
        }
        const html = res.body;
        const block = findArticleBlock(html);
        const text = collapseWhitespace(stripTags(block));
        return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
    }
    catch (err) {
        log.warn({ err, url }, "[extractor] fetch failed");
        return null;
    }
}
// ---------------------------------------------------------------------------
// GitHub README
// ---------------------------------------------------------------------------
function isGitHubReadmeUrl(url) {
    return /^https?:\/\/(www\.)?github\.com\/[^/]+\/[^/]+\/?$/i.test(url);
}
async function extractGitHubReadme(url, log, timeoutMs) {
    try {
        const m = /github\.com\/([^/]+)\/([^/?#]+)/i.exec(url);
        if (!m)
            return null;
        const [, owner, repo] = m;
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`;
        const res = await fetchPublicText(rawUrl, { timeoutMs, maxBytes: MAX_FETCH_BYTES, userAgent: "plutomis/1.0", accept: "text/plain, */*;q=0.5", contentTypes: TEXT_TYPES });
        if (!res) {
            log.warn({ url: rawUrl }, "[extractor] github readme not fetched");
            return null;
        }
        let text = res.body;
        if (text.length > MAX_TEXT_LENGTH)
            text = text.slice(0, MAX_TEXT_LENGTH);
        return text;
    }
    catch (err) {
        log.warn({ err, url }, "[extractor] github readme failed");
        return null;
    }
}
// ---------------------------------------------------------------------------
// Reddit thread
// ---------------------------------------------------------------------------
function isRedditThreadUrl(url) {
    return /^https?:\/\/(www\.)?reddit\.com\/r\/[^/]+\/comments\/[^/]+/i.test(url);
}
async function extractRedditThread(url, log, timeoutMs) {
    try {
        const jsonUrl = url.replace(/\/?(\?.*)?$/, ".json$1");
        const res = await fetchPublicText(jsonUrl, { timeoutMs, maxBytes: 5_000_000, userAgent: "plutomis:1.0 (admin@localhost)", accept: "application/json", contentTypes: /json/i });
        if (!res) {
            log.warn({ url: jsonUrl }, "[extractor] reddit thread not fetched");
            return null;
        }
        const data = JSON.parse(res.body);
        if (!Array.isArray(data) || data.length < 1)
            return null;
        const post = data[0]?.data?.children?.[0]?.data;
        if (!post)
            return null;
        const parts = [];
        if (post.title)
            parts.push(`# ${post.title}`);
        if (post.selftext)
            parts.push(post.selftext);
        // Top 5 comments from data[1]
        if (data[1]) {
            const topComments = (data[1].data?.children ?? [])
                .map((c) => {
                const d = c.data;
                return d?.selftext ?? d?.body ?? "";
            })
                .filter((s) => s && s.length > 20)
                .slice(0, 5);
            if (topComments.length) {
                parts.push("\n## Top comments:");
                parts.push(...topComments);
            }
        }
        const text = collapseWhitespace(parts.join("\n\n"));
        return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
    }
    catch (err) {
        log.warn({ err, url }, "[extractor] reddit json failed");
        return null;
    }
}
