/**
 * The lead's About text and own recent posts for the "Pluto follow-ups" follow-ups (migration 104, table lead_profile_extras).
 *
 * Read LAZILY: only when an AI follow-up is written for the lead, at most one profile read and one posts read, through the sender's LinkedIn account
 * (Unipile: GET /users/{id}, field `summary` = the About text; GET /users/{id}/posts). The answer is cached for 30 days. A failure never blocks the
 * follow-up: the text is written without the extras and the reason is recorded (follow_up_ai_messages.extras_status).
 *
 * Call caps (same pattern as the daily leads feature, linkedin_api_usage):
 *   - each read is counted against the account for the UTC day under its own key ("fx:" + the Unipile account id) and refused above
 *     FOLLOW_UP_EXTRAS_MAX_CALLS_PER_ACCOUNT (default 40, so about 20 leads a day per account);
 *   - and refused when the account's own usage row (the daily leads counter) is already at DAILY_LEADS_MAX_CALLS_PER_ACCOUNT (default 200);
 *   - a 429 (LinkedInRateLimited) or a spent budget is not retried before the next day; other errors not before 6 hours.
 * LinkedIn may answer with `throttled_sections`: that is "withheld", never "nothing there", so it is not cached as empty.
 *
 * Stored: only what the lead published on LinkedIn: their About text, and original posts written by the lead (never reposts or posts of others).
 * About is cut to 1500 characters, posts to 5 of 400. The text is untrusted data: the prompt marks it as such and the grounding gate lets the
 * AI refer to it.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { spendToday, usedToday } from "../../lib/linkedin-usage.js";
import { fetchLinkedInProfile, unipileFetch } from "../../lib/unipile.js";
import { classifyUnipileError, LinkedInBudgetExhausted, LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { EXTRAS_ABOUT_MAX, EXTRAS_POSTS_MAX, EXTRAS_POST_MAX } from "../../lib/sop-follow-up.js";
import { upstreamStatus } from "../../lib/provider-errors.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void } | undefined;

export const EXTRAS_TTL_DAYS = 30;
const ERROR_RETRY_HOURS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type ExtrasStatus = "ok" | "cached" | "none" | "rate_limited" | "budget" | "throttled" | "error" | "no_account";
export type LeadExtras = { about: string; posts: { date: string; text: string }[]; status: ExtrasStatus };
export const EMPTY_EXTRAS = (status: ExtrasStatus): LeadExtras => ({ about: "", posts: [], status });

export type ExtrasFetchers = {
    fetchProfile: (profileId: string, unipileAccountId: string) => Promise<any>;
    fetchPosts: (profileId: string, unipileAccountId: string) => Promise<any>;
    /** counts one call for the account and throws LinkedInBudgetExhausted when the day's budget is used up */
    spend: (unipileAccountId: string) => Promise<void>;
};

const extrasCap = () => {
    const n = Number(process.env.FOLLOW_UP_EXTRAS_MAX_CALLS_PER_ACCOUNT);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 40;
};
const sharedCap = () => {
    const n = Number(process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 200;
};

async function spendCall(unipileAccountId: string): Promise<void> {
    if ((await usedToday(unipileAccountId, "shared")) >= sharedCap()) throw new LinkedInBudgetExhausted();
    if ((await spendToday(unipileAccountId, "fx")) > extrasCap()) throw new LinkedInBudgetExhausted();
}

export const realFetchers: ExtrasFetchers = {
    fetchProfile: (profileId, unipileAccountId) => fetchLinkedInProfile(profileId, unipileAccountId),
    fetchPosts: (profileId, unipileAccountId) => unipileFetch(`/api/v1/users/${encodeURIComponent(profileId)}/posts?account_id=${encodeURIComponent(unipileAccountId)}&limit=20`, { method: "GET", headers: { accept: "application/json" } }),
    spend: spendCall,
};

/** One line of text: control characters and angle brackets removed, whitespace collapsed, bounded. */
const clean = (v: unknown, max: number) =>
    String(v ?? "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/[<>`]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);

/** The About text of a LinkedIn profile answer. Unipile calls it `summary`. */
export function aboutFrom(profile: any): string {
    return clean(profile?.summary ?? profile?.about ?? "", EXTRAS_ABOUT_MAX);
}

const asList = (data: any): any[] => {
    if (Array.isArray(data)) return data;
    for (const k of ["items", "data", "posts", "results"]) if (Array.isArray(data?.[k])) return data[k];
    return [];
};
const isoDay = (v: unknown) => {
    const d = new Date(String(v ?? ""));
    return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

/**
 * The lead's own original posts, newest first. A post counts only when the lead is its author (the author id is the lead's profile id, or the
 * public identifier matches) and it is not a repost: nothing the lead did not publish is stored.
 */
export function postsFrom(data: any, profileId: string, publicIdentifier: string | null): { date: string; text: string }[] {
    const own = asList(data).filter((p) => {
        if (!p || p.is_repost === true) return false;
        const a = p.author ?? {};
        const byId = !!a.id && String(a.id) === String(profileId);
        const byName = !!publicIdentifier && !!a.public_identifier && String(a.public_identifier).toLowerCase() === publicIdentifier.toLowerCase();
        return byId || byName;
    });
    const rows = own
        .map((p) => ({ date: isoDay(p.parsed_datetime ?? p.date ?? p.created_at), text: clean(p.text, EXTRAS_POST_MAX) }))
        .filter((p) => p.text.length >= 10);
    rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return rows.slice(0, EXTRAS_POSTS_MAX);
}

const parsePosts = (raw: unknown): { date: string; text: string }[] => {
    try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        return Array.isArray(v) ? v.filter((p) => p && typeof p.text === "string").map((p) => ({ date: String(p.date ?? ""), text: String(p.text) })).slice(0, EXTRAS_POSTS_MAX) : [];
    } catch {
        return [];
    }
};

const statusOfError = (err: unknown): { status: "rate_limited" | "budget" | "error"; retryMs: number; code: string } => {
    const e = classifyUnipileError(err);
    if (e instanceof LinkedInRateLimited) return { status: "rate_limited", retryMs: DAY_MS, code: "rate_limited" };
    if (e instanceof LinkedInBudgetExhausted) return { status: "budget", retryMs: DAY_MS, code: "budget" };
    return { status: "error", retryMs: ERROR_RETRY_HOURS * HOUR_MS, code: (upstreamStatus(e) !== null ? `LinkedIn ${upstreamStatus(e)}` : "error").slice(0, 40) };
};

export async function loadLeadExtras(input: {
    workspaceId: string; lead: any; unipileAccountId: string | null; log?: Log; fetchers?: ExtrasFetchers; now?: Date;
}): Promise<LeadExtras> {
    const f = input.fetchers ?? realFetchers;
    const now = input.now ?? new Date();
    const leadId = String(input.lead.id);
    const profileId = String(input.lead.profile_id ?? "");
    let row: any = null;
    try {
        row = await queryOne(`SELECT * FROM lead_profile_extras WHERE lead_id = ? LIMIT 1`, [leadId]);
    } catch (err: any) {
        // migration 104 not applied: no cache means no reads (nothing could be stored), the follow-up is written without extras
        input.log?.warn?.({ err: err?.message }, "[SOP_FOLLOW_UP] lead_profile_extras not readable");
        return EMPTY_EXTRAS("error");
    }
    const cached = (): LeadExtras => ({ about: String(row?.about_text ?? ""), posts: parsePosts(row?.posts_json), status: "cached" });
    if (row?.fetched_at && now.getTime() - new Date(row.fetched_at).getTime() < EXTRAS_TTL_DAYS * DAY_MS) return cached();
    if (row?.next_try_at && new Date(row.next_try_at).getTime() > now.getTime()) {
        const status = (["rate_limited", "budget", "throttled", "error"] as const).find((s) => s === row.profile_status || s === row.posts_status) ?? "error";
        return { ...cached(), status };
    }
    if (!input.unipileAccountId || !profileId) return EMPTY_EXTRAS("no_account");

    let about = "";
    let posts: { date: string; text: string }[] = [];
    let profileStatus: string = "ok";
    let postsStatus: string = "ok";
    let retryMs = 0;
    let lastError: string | null = null;
    let publicId: string | null = null;
    const fail = (err: unknown, which: "profile" | "posts") => {
        const s = statusOfError(err);
        if (which === "profile") profileStatus = s.status;
        else postsStatus = s.status;
        retryMs = Math.max(retryMs, s.retryMs);
        lastError = s.code;
    };

    try {
        await f.spend(input.unipileAccountId);
        const profile = await f.fetchProfile(profileId, input.unipileAccountId);
        publicId = typeof profile?.public_identifier === "string" ? profile.public_identifier : null;
        about = aboutFrom(profile);
        if (Array.isArray(profile?.throttled_sections) && profile.throttled_sections.length > 0) {
            // LinkedIn withheld parts of the profile: an empty About here means "not seen", not "none"
            profileStatus = "throttled";
            retryMs = Math.max(retryMs, DAY_MS);
            lastError = "throttled_sections";
        } else if (!about) profileStatus = "empty";
    } catch (err) {
        fail(err, "profile");
    }
    // a rate limit or a spent budget on the profile read also ends the posts read: do not push on
    if (profileStatus !== "rate_limited" && profileStatus !== "budget") {
        try {
            await f.spend(input.unipileAccountId);
            posts = postsFrom(await f.fetchPosts(profileId, input.unipileAccountId), profileId, publicId);
            if (posts.length === 0) postsStatus = "empty";
        } catch (err) {
            fail(err, "posts");
        }
    } else {
        postsStatus = profileStatus;
    }

    const failed = [profileStatus, postsStatus].some((s) => ["rate_limited", "budget", "throttled", "error"].includes(s));
    const fetchedAt = failed ? null : now;
    const nextTry = failed ? new Date(now.getTime() + (retryMs || ERROR_RETRY_HOURS * HOUR_MS)) : null;
    try {
        await execute(
            `INSERT INTO lead_profile_extras (lead_id, workspace_id, profile_id, about_text, posts_json, source, profile_status, posts_status, fetched_at, attempted_at, next_try_at, last_error)
             VALUES (?, ?, ?, ?, ?, 'unipile', ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE profile_id = VALUES(profile_id), about_text = VALUES(about_text), posts_json = VALUES(posts_json), profile_status = VALUES(profile_status),
               posts_status = VALUES(posts_status), fetched_at = VALUES(fetched_at), attempted_at = VALUES(attempted_at), next_try_at = VALUES(next_try_at), last_error = VALUES(last_error), updated_at = NOW(3)`,
            [leadId, input.workspaceId, profileId.slice(0, 255), about || null, JSON.stringify(posts), profileStatus, postsStatus, fetchedAt, now, nextTry, lastError],
        );
    } catch (err: any) {
        input.log?.warn?.({ err: err?.message }, "[SOP_FOLLOW_UP] lead extras could not be cached");
    }
    const worst = (["rate_limited", "budget", "throttled", "error"] as const).find((s) => s === profileStatus || s === postsStatus);
    if (worst) {
        input.log?.warn?.({ lead_id: leadId, status: worst }, "[SOP_FOLLOW_UP] lead About/posts not available, writing without them");
        return { about, posts, status: worst };
    }
    return { about, posts, status: about || posts.length ? "ok" : "none" };
}

/** For tests and the admin: how many rows are cached. */
export async function extrasCount(workspaceId: string): Promise<number> {
    const r = (await query(`SELECT COUNT(*) AS n FROM lead_profile_extras WHERE workspace_id = ?`, [workspaceId])) as any[];
    return Number(r[0]?.n ?? 0);
}
