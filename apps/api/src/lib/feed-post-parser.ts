const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MS_PER_WEEK = 7 * MS_PER_DAY;
/**
 * Match a relative-time string at the START of the text, such as
 * "5m", "2h", "3d", "1w", "6mo", "2y", "4d •   ", "52m •   ".
 *
 * REJECT tenure strings ("Founder • 2y", "5y on LinkedIn") — these have
 * word characters BEFORE the number. Real post ages start with a digit.
 * Handles bullets/spaces after the unit (e.g. "4d •   ").
 */
const RELATIVE_TIME_RE = /^\s*(\d+)\s*(m|min|h|hr|d|w|mo|y)/i;
const RELATIVE_UNIT_MS = {
    m: MS_PER_MINUTE,
    min: MS_PER_MINUTE,
    h: MS_PER_HOUR,
    hr: MS_PER_HOUR,
    d: MS_PER_DAY,
    w: MS_PER_WEEK,
    mo: 30 * MS_PER_DAY,
    y: 365 * MS_PER_DAY,
};
export function parseRelativeTime(text) {
    if (!text || typeof text !== "string")
        return null;
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    const match = trimmed.match(RELATIVE_TIME_RE);
    if (!match)
        return null;
    const n = parseInt(match[1], 10);
    if (!Number.isFinite(n) || n < 0)
        return null;
    const unit = match[2].toLowerCase();
    const ms = RELATIVE_UNIT_MS[unit];
    if (ms === undefined)
        return null;
    return n * ms;
}
function pickStr(obj, ...paths) {
    if (!obj)
        return null;
    for (const path of paths) {
        const parts = path.split(".");
        let cur = obj;
        for (const part of parts) {
            if (cur && typeof cur === "object")
                cur = cur[part];
            else {
                cur = null;
                break;
            }
        }
        if (typeof cur === "string" && cur.trim())
            return cur;
        if (typeof cur === "number" && Number.isFinite(cur))
            return String(cur);
    }
    return null;
}
function pickNum(obj, ...paths) {
    if (!obj)
        return 0;
    for (const path of paths) {
        const parts = path.split(".");
        let cur = obj;
        for (const part of parts) {
            if (cur && typeof cur === "object")
                cur = cur[part];
            else {
                cur = null;
                break;
            }
        }
        if (typeof cur === "number" && Number.isFinite(cur))
            return cur;
    }
    return 0;
}
/**
 * Try to extract a post's age (in ms, relative to now) from the Voyager update object.
 *
 * Sources tried, in priority order:
 *  1. ISO `createdAt` / `publishedAt` / `postedAt` strings
 *  2. Unix-ms `createdAt` / `publishedAt` / `postedAt` numbers
 *  3. Relative-time string in actor.subDescription.text / actor.description.text /
 *     socialDetail.subDescription.text / content.publishedAtDisplay
 *
 * Returns null if no signal is found — caller should drop the post (conservative).
 */
export function extractPostAgeMs(update, now = Date.now()) {
    const socialDetail = (update.socialDetail || {});
    const metadata = (update.metadata || {});
    const content = (update.content || {});
    const actor = (update.actor || {});
    // 1) ISO / unix-ms timestamps
    const isoCandidates = [
        pickStr(socialDetail, "createdAt"),
        pickStr(socialDetail, "publishedAt"),
        pickStr(metadata, "createdAt"),
        pickStr(metadata, "publishedAt"),
        pickStr(content, "publishedAt"),
        pickStr(content, "createdAt"),
        pickStr(update, "createdAt"),
        pickStr(update, "publishedAt"),
        pickStr(update, "postedAt"),
    ].filter((x) => typeof x === "string" && x.length > 0);
    for (const candidate of isoCandidates) {
        const asNum = Number(candidate);
        if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
            const msAgo = now - asNum;
            if (msAgo >= 0 && msAgo < 365 * 5 * MS_PER_DAY)
                return { ageMs: msAgo, source: "created_at" };
            if (asNum > 1e12 && msAgo < 0 && Math.abs(msAgo) < 365 * MS_PER_DAY) {
                return { ageMs: -msAgo, source: "created_at" };
            }
        }
        const parsed = Date.parse(candidate);
        if (Number.isFinite(parsed)) {
            const msAgo = now - parsed;
            if (msAgo >= 0 && msAgo < 365 * 5 * MS_PER_DAY)
                return { ageMs: msAgo, source: "created_at" };
            if (msAgo < 0 && Math.abs(msAgo) < 365 * MS_PER_DAY) {
                return { ageMs: -msAgo, source: "created_at" };
            }
        }
    }
    // 2) Relative-time strings (only accept PURE ones — no bullets, no words)
    const relCandidates = [
        pickStr(actor, "subDescription.text"),
        pickStr(actor, "description.text"),
        pickStr(socialDetail, "subDescription.text"),
        pickStr(content, "publishedAtDisplay"),
        pickStr(update, "relativeTime"),
        pickStr(update, "postedRelative"),
    ];
    for (const candidate of relCandidates) {
        const ms = parseRelativeTime(candidate);
        if (ms !== null && ms >= 0 && ms < 365 * 5 * MS_PER_DAY) {
            return { ageMs: ms, source: "relative_time" };
        }
    }
    return null;
}
/** The first LinkedIn post reference (activity, ugcPost, share or groupPost) inside any urn, compound or not: "urn:li:activity:123". */
export function firstPostUrn(...inputs: unknown[]): string | null {
    for (const input of inputs) {
        const m = typeof input === "string" ? input.match(/urn:li:(activity|ugcPost|share|groupPost):\d+/) : null;
        if (m) return m[0];
    }
    return null;
}

/**
 * The post's numeric id from its urn. A compound urn ("urn:li:fsd_update:(urn:li:activity:A,...,urn:li:activity:B)") gives the FIRST post
 * reference, the same one the post link uses; it used to be the text after the last ":", which for a compound urn is "B)", and that
 * id with its ")" went to Unipile (422, 2026-11-19). Never anything but digits.
 */
export function postIdFromUrn(urn: unknown): string {
    const typed = firstPostUrn(urn);
    if (typed) return typed.split(":").pop() || "";
    const s = String(urn ?? "");
    const tail = s.split(":").pop() || "";
    if (/^\d+$/.test(tail)) return tail;
    const digits = s.match(/\d{6,}/g);
    return digits ? digits[digits.length - 1] : "";
}

/**
 * Parse a single Voyager feed element into a normalized post shape.
 * Returns null if the element has no usable URN.
 */
export function parseVoyagerFeedElement(element) {
    if (!element || typeof element !== "object")
        return null;
    const elementObj = element;
    const update = (elementObj.update || elementObj);
    if (!update || typeof update !== "object")
        return null;
    const metadata = (update.metadata || {});
    const urn = pickStr(update, "metadata.backendUrn", "updateMetadata.urn", "urn") || "";
    if (!urn)
        return null;
    const postId = postIdFromUrn(urn);
    const socialDetail = (update.socialDetail || {});
    const socialId = pickStr(socialDetail, "urn", "socialDetailEntityUrn", "socialPermalinkUrn") ||
        pickStr(update, "updateMetadata.urn") ||
        urn;
    function extractUgcmPostUrn(input) {
        if (!input)
            return "";
        const m = input.match(/urn:li:ugcPost:\d+/);
        return m ? m[0] : "";
    }
    const ugcPostUrn = extractUgcmPostUrn(pickStr(socialDetail, "urn")) ||
        extractUgcmPostUrn(pickStr(update, "resharedUpdate.socialDetail.urn")) ||
        extractUgcmPostUrn(pickStr(update, "resharedUpdate.metadata.backendUrn"));
    const author = pickStr(update, "actor.name.text") || "";
    const commentaryText = (() => {
        const direct = update.commentary;
        if (typeof direct?.text === "string")
            return direct.text;
        if (direct?.text && typeof direct.text === "object") {
            const t = direct.text.text;
            if (typeof t === "string")
                return t;
        }
        const doc = update.content?.documentComponent?.document;
        if (typeof doc?.title === "string")
            return doc.title;
        const comm = update.content?.commentaryComponent?.text;
        if (typeof comm?.text === "string")
            return comm.text;
        const reshared = update.resharedUpdate?.commentary;
        if (typeof reshared?.text === "string")
            return reshared.text;
        if (reshared?.text && typeof reshared.text === "object") {
            const t = reshared.text.text;
            if (typeof t === "string")
                return t;
        }
        return "";
    })();
    const socialCounts = (socialDetail.totalSocialActivityCounts || {});
    const likes = pickNum(socialCounts, "numLikes");
    const comments = pickNum(socialCounts, "numComments");
    const shares = pickNum(socialCounts, "numShares");
    const totalEngagement = likes + comments + shares;
    const authorUrn = pickStr(update, "actor.urn", "actor.entityUrn", "resharedUpdate.actor.urn") || "";
    const profileUrl = pickStr(update, "actor.navigationContext.actionTarget", "resharedUpdate.actor.navigationContext.actionTarget") || "";
    let authorId = "";
    if (profileUrl) {
        const m = profileUrl.match(/linkedin\.com\/in\/([^?\/]+)/);
        if (m)
            authorId = m[1];
    }
    if (!authorId && authorUrn && !authorUrn.includes("viewAttributedMember")) {
        authorId = authorUrn.split(":").pop() || "";
    }
    if (!authorId) {
        const actorId = update.actor?.actorId;
        if (typeof actorId === "string" && actorId && actorId !== "viewAttributedMember") {
            authorId = actorId;
        }
    }
    const age = extractPostAgeMs(update);
    const subDescriptionRaw = pickStr(update, "actor.subDescription.text") || "";
    return {
        urn,
        post_id: postId,
        social_id: socialId,
        author,
        author_name: author,
        content: commentaryText,
        likes,
        comments,
        shares,
        total_engagement: totalEngagement,
        author_urn: authorUrn,
        author_id: authorId,
        profile_url: profileUrl,
        age_ms: age ? age.ageMs : null,
        age_source: age ? age.source : "unknown",
        sub_description: subDescriptionRaw,
        ugc_post_urn: ugcPostUrn,
    };
}
/**
 * Maximum post age in milliseconds, configurable via env var `FEED_AUTO_MAX_POST_AGE_DAYS`.
 * Defaults to 30 days. Set to `0` to disable filtering.
 */
export function getMaxPostAgeMs() {
    const raw = process.env.FEED_AUTO_MAX_POST_AGE_DAYS;
    if (raw === "0")
        return 0;
    const days = raw ? parseInt(raw, 10) : 30;
    if (!Number.isFinite(days) || days <= 0)
        return 30 * MS_PER_DAY;
    return days * MS_PER_DAY;
}
/**
 * Strip "Promoted" posts from the list. These are LinkedIn ads/sponsored content
 * and should never be commented on or interacted with.
 */
export function filterPromotedPosts(posts) {
    const kept = [];
    const droppedPromoted = [];
    for (const post of posts) {
        if (post.sub_description?.trim().toLowerCase() === "promoted") {
            droppedPromoted.push(post);
        }
        else {
            kept.push(post);
        }
    }
    return { kept, droppedPromoted };
}
/**
 * Drop posts older than `maxAgeMs`, posts whose age cannot be determined,
 * and "Promoted" posts (sponsored/ads).
 *
 * Behavior:
 *  - `maxAgeMs === 0` disables age filtering entirely (kept = all non-promoted).
 *  - Posts with `age_ms === null` are dropped unless `keepUnknown === true`.
 *  - "Promoted" posts are always dropped (tracked in `droppedPromoted`).
 */
export function filterPostsByAge(posts, maxAgeMs, options = {}) {
    const kept = [];
    const droppedStale = [];
    const droppedUnknown = [];
    const droppedPromoted = [];
    for (const post of posts) {
        if (post.sub_description.trim().toLowerCase() === "promoted") {
            droppedPromoted.push(post);
            continue;
        }
        if (post.age_ms === null) {
            if (options.keepUnknown)
                kept.push(post);
            else
                droppedUnknown.push(post);
            continue;
        }
        if (maxAgeMs > 0 && post.age_ms > maxAgeMs) {
            droppedStale.push(post);
        }
        else {
            kept.push(post);
        }
    }
    return { kept, droppedStale, droppedUnknown, droppedPromoted };
}
