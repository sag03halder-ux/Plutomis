/**
 * Pure helpers for the Content Automation suite: keyword normalisation, the
 * working-hours shape the engines read, the derived comment prompt, and which
 * Trend monitor follows the shared keywords. No I/O, so all of it is unit-tested.
 */

export const MAX_KEYWORDS = 300; // matches the Trend monitor limit
export const MAX_KEYWORD_LENGTH = 200;
export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** Accepts string[] or a comma/newline separated string. Trims, collapses spaces, dedupes case-insensitively. */
export function normalizeKeywords(input) {
    const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[\n,]/) : [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        const keyword = String(item ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_KEYWORD_LENGTH);
        if (!keyword)
            continue;
        const key = keyword.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(keyword);
        if (out.length >= MAX_KEYWORDS)
            break;
    }
    return out;
}

/** Reads a keywords column that may be a JSON string, an array, or empty. */
export function parseKeywordsColumn(value) {
    if (Array.isArray(value))
        return normalizeKeywords(value);
    if (typeof value !== "string" || !value)
        return [];
    try {
        return normalizeKeywords(JSON.parse(value));
    }
    catch {
        return [];
    }
}

/** days: 1 (Monday) to 7 (Sunday). Returns the object `isWithinWorkingHours` expects. */
export function buildWorkingHours({ days, from, to }) {
    const active = new Set(days);
    const out = {};
    WEEKDAYS.forEach((name, i) => {
        out[name] = { active: active.has(i + 1), from, to };
    });
    return out;
}

/** Inverse of buildWorkingHours for the form. Tolerates double-encoded JSON like the engine does. */
export function readSchedule(workingHours, fallback = { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" }) {
    let parsed = workingHours;
    try {
        while (typeof parsed === "string")
            parsed = JSON.parse(parsed);
    }
    catch {
        return fallback;
    }
    if (!parsed || typeof parsed !== "object")
        return fallback;
    const days = [];
    let from = null;
    let to = null;
    WEEKDAYS.forEach((name, i) => {
        const d = parsed[name];
        if (d?.active) {
            days.push(i + 1);
            from = from ?? d.from ?? null;
            to = to ?? d.to ?? null;
        }
    });
    if (days.length === 0)
        return fallback;
    return { days, from: from ?? fallback.from, to: to ?? fallback.to };
}

/** UTC date string (YYYY-MM-DD) has passed. null/undefined = never ends. */
export function runUntilExpired(runUntil, now = new Date()) {
    if (!runUntil)
        return false;
    const day = runUntil instanceof Date ? runUntil.toISOString().slice(0, 10) : String(runUntil).slice(0, 10);
    return now.toISOString().slice(0, 10) > day;
}

/**
 * The system prompt Feed Automation gives the comment writer, derived from the
 * workspace Brand Voice and ICP so posts and comments sound like the same person.
 * Mirrors the linkedin-comment-drafter skill's rules (short, specific, no pitch).
 */
export function buildCommentPrompt({ voice, icp, redLines = null as any }) {
    const tone = voice?.voice_tone || "professional";
    const lines = [
        "You write LinkedIn comments as the account owner, replying to someone else's post.",
        `Voice: ${(voice?.voice_prompt || "plain, warm and direct").trim()}`,
        `Tone: ${tone}.`,
    ];
    if (voice?.voice_audience?.trim())
        lines.push(`You are writing for: ${voice.voice_audience.trim()}.`);
    if (icp?.summary?.trim())
        lines.push(`The people we want to be seen by: ${icp.summary.trim()}`);
    lines.push("", "Rules:", "- 1 to 3 short sentences, about 200 to 350 characters.", "- React to one specific point in the post. Add a real observation or a short, genuine question. No generic praise.", "- No hashtags, no links, no pitch, no emojis unless the voice above uses them.", "- Never use em dashes. Plain punctuation.", "- Never open by repeating the post back.");
    // red lines from the Business Profile (words and claims never to use, topics never to raise); absent for a workspace without them
    const avoid = [voice?.forbidden_words?.trim() || "", ...(redLines?.forbidden_words ?? [])].filter(Boolean).join(", ");
    if (avoid)
        lines.push(`- Never use these words or phrases: ${avoid}.`);
    if (redLines?.forbidden_claims?.length)
        lines.push(`- Never claim: ${redLines.forbidden_claims.join("; ")}.`);
    if (redLines?.forbidden_topics?.length)
        lines.push(`- Never bring up: ${redLines.forbidden_topics.join("; ")}.`);
    lines.push("", "Output only the comment text.");
    return lines.join("\n");
}

/**
 * Which Trend monitor follows the shared keywords. Prefer the one already
 * linked; otherwise adopt an existing monitor (seat limits make creating a
 * second one unreliable); create only when the workspace has none.
 */
export function pickMonitorToManage(monitors, managedId) {
    const linked = managedId ? monitors.find((m) => m.id === managedId) : null;
    if (linked)
        return { action: "update", monitor: linked };
    if (monitors.length > 0) {
        const adopt = monitors.find((m) => Number(m.enabled) === 1) ?? monitors[0];
        return { action: "adopt", monitor: adopt };
    }
    return { action: "create", monitor: null };
}
