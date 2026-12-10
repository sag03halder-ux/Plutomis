/**
 * Every LinkedIn call the Recruit suite makes, in one place. Each call goes through the existing Unipile client (lib/unipile.ts `unipileFetch`) and is
 * counted first against the account's daily budget, the same way the Xupy follow-up extras count theirs (linkedin_api_usage):
 *   - under its own key ("rc:" + the Unipile account id), refused above RECRUIT_MAX_CALLS_PER_ACCOUNT (default 100 a UTC day);
 *   - and refused when the account's own row (the daily leads counter) is already at DAILY_LEADS_MAX_CALLS_PER_ACCOUNT (default 200 here, as in the extras).
 * A refused call never reaches LinkedIn. A 429 becomes LinkedInRateLimited. Nothing here retries.
 *
 * Endpoints (research.md has the sources): POST /api/v1/linkedin/search, GET /api/v1/users/{id}, POST /api/v1/linkedin/jobs,
 * POST /api/v1/linkedin/jobs/{draft}/publish, POST /api/v1/linkedin/jobs/{id}/close, GET /api/v1/linkedin/jobs/{id}/applicants.
 * Tests replace the whole gateway (setRecruitGateway); no test calls LinkedIn.
 */
import { execute, queryOne } from "@plutomis/db";
import { spendToday, usedToday } from "../../lib/linkedin-usage.js";
import { unipileFetch } from "../../lib/unipile.js";
import { classifyUnipileError, LinkedInBudgetExhausted } from "../../lib/linkedin-limits.js";

const TIMEOUT_MS = 20000;

const recruitCap = () => {
    const n = Number(process.env.RECRUIT_MAX_CALLS_PER_ACCOUNT);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 100;
};
const sharedCap = () => {
    const n = Number(process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 200;
};
export const usageKey = (unipileAccountId: string) => `rc:${unipileAccountId}`.slice(0, 64);
const today = () => new Date().toISOString().slice(0, 10);

/** Counts one call for the account and throws LinkedInBudgetExhausted when today's budget is used up (the call is then not made). */
export async function spendRecruitCall(unipileAccountId: string): Promise<void> {
    if ((await usedToday(unipileAccountId, "shared")) >= sharedCap()) throw new LinkedInBudgetExhausted();
    if ((await spendToday(unipileAccountId, "rc")) > recruitCap()) throw new LinkedInBudgetExhausted();
}

/** Calls left today for this account (for the page: "about N searches left today"). */
export async function recruitCallsLeft(unipileAccountId: string): Promise<number> {
    if ((await usedToday(unipileAccountId, "shared")) >= sharedCap()) return 0;
    return Math.max(0, recruitCap() - (await usedToday(unipileAccountId, "rc")));
}

export interface RecruitGateway {
    search(unipileAccountId: string, body: Record<string, unknown>, cursor: string | null, limit: number): Promise<any>;
    profile(unipileAccountId: string, profileId: string, api: "classic" | "sales_navigator" | "recruiter"): Promise<any>;
    createJobDraft(unipileAccountId: string, body: Record<string, unknown>): Promise<any>;
    publishJob(unipileAccountId: string, draftId: string, body: Record<string, unknown>): Promise<any>;
    closeJob(unipileAccountId: string, jobId: string, service: "CLASSIC" | "RECRUITER"): Promise<any>;
    applicants(unipileAccountId: string, jobId: string, cursor: string | null, service: "CLASSIC" | "RECRUITER"): Promise<any>;
}

const call = async (unipileAccountId: string, path: string, init: RequestInit = {}) => {
    await spendRecruitCall(unipileAccountId);
    try {
        return await unipileFetch(path, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
        throw classifyUnipileError(err);
    }
};
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const q = (o: Record<string, string | null | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "") p.set(k, v);
    return p.toString();
};

export const realGateway: RecruitGateway = {
    search: (acc, body, cursor, limit) => call(acc, `/api/v1/linkedin/search?${q({ account_id: acc, limit: String(limit), cursor })}`, json(body)), // the cursor rides in the query with the same body, as the daily leads and Sales Navigator searches send it in production
    profile: (acc, id, api) =>
        call(acc, `/api/v1/users/${encodeURIComponent(id)}?${q({ account_id: acc, linkedin_sections: "*", linkedin_api: api === "classic" ? null : api })}`),
    createJobDraft: (acc, body) => call(acc, "/api/v1/linkedin/jobs", json({ ...body, account_id: acc })),
    publishJob: (acc, draftId, body) => call(acc, `/api/v1/linkedin/jobs/${encodeURIComponent(draftId)}/publish`, json({ ...body, account_id: acc })),
    closeJob: (acc, jobId, service) => call(acc, `/api/v1/linkedin/jobs/${encodeURIComponent(jobId)}/close?${q({ account_id: acc, service })}`, json({ account_id: acc })),
    applicants: (acc, jobId, cursor, service) => call(acc, `/api/v1/linkedin/jobs/${encodeURIComponent(jobId)}/applicants?${q({ account_id: acc, service, cursor, limit: "50" })}`),
};

let current: RecruitGateway = realGateway;
export const recruitGateway = (): RecruitGateway => current;
/** Tests only: swap the gateway (pass null to restore the real one). */
export function setRecruitGateway(g: RecruitGateway | null): void {
    current = g ?? realGateway;
}

/** Unipile's error type for a seat the account does not have ("errors/feature_not_subscribed"), from the message unipileFetch throws. */
export function isNotSubscribed(err: unknown): boolean {
    const m = err instanceof Error ? err.message : String(err);
    return /Unipile 403/.test(m) && /feature_not_subscribed|subscription/i.test(m);
}
