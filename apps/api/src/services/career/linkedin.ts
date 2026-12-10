/**
 * Career's door to LinkedIn. Every call goes through the existing Unipile client (lib/unipile.ts `unipileFetch`) and is counted against the SAME
 * per-account daily call cap as the daily leads feature (`spendCall`, table linkedin_api_usage, DAILY_LEADS_MAX_CALLS_PER_ACCOUNT, default 450): one
 * budget per LinkedIn account, whatever feature spends it. A 429 from LinkedIn stops the work (classifyUnipileError).
 *
 * Only the person's OWN connected LinkedIn account is used (linkedin_accounts.user_id = the signed-in person). A teammate's account is never used to
 * search jobs or read profiles for someone else. Nothing here writes to LinkedIn: searches and reads only.
 *
 * The routes take a factory (`opts.linkedin`) so tests replace every call; production uses realCareerLinkedIn.
 */
import { queryOne } from "@plutomis/db";
import { usedToday } from "../../lib/linkedin-usage.js";
import { unipileFetch } from "../../lib/unipile.js";
import { classifyUnipileError, LinkedInBudgetExhausted, LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { accountCallCap, spendCall } from "../daily-leads/daily-leads.service.js";
import { CrmError, type CrmContext } from "../crm/common.js";
import { parseCompany, parseJobDetail, parseJobItem, parseOwnProfile, parseParameterItems, parsePerson, type CompanyFacts, type JobCard, type JobDetail, type OwnProfile, type PersonCard } from "./parse.js";

const TIMEOUT_MS = 20000;

export interface CareerAccount {
    /** linkedin_accounts.id */
    id: string;
    /** the Unipile account id */
    account_id: string;
    provider_id: string | null;
    name: string | null;
}

export interface CareerLinkedIn {
    searchJobs(body: Record<string, unknown>, cursor: string | null, limit?: number): Promise<{ items: JobCard[]; cursor: string | null }>;
    getJob(linkedinJobId: string): Promise<JobDetail>;
    getCompany(companyId: string): Promise<CompanyFacts>;
    searchPeople(body: Record<string, unknown>, limit?: number): Promise<PersonCard[]>;
    lookup(type: "LOCATION" | "COMPANY", keywords: string): Promise<{ id: string; label: string }[]>;
    ownProfile(): Promise<OwnProfile>;
}

export type CareerLinkedInFactory = (account: CareerAccount) => CareerLinkedIn;

export const noAccount = () =>
    new CrmError(409, "no_linkedin_account", "Connect your own LinkedIn account first (LinkedIn accounts page). Career only uses your own account.");
export const budgetUsed = () =>
    new CrmError(429, "linkedin_budget", "Your LinkedIn account has used today's safe number of LinkedIn lookups. It resets at 00:00 UTC.");
export const slowDown = () => new CrmError(429, "linkedin_rate_limited", "LinkedIn asked us to slow down. Try again in an hour.");

/** The person's own active LinkedIn account in this workspace, or null. */
export async function ownAccount(ctx: CrmContext): Promise<CareerAccount | null> {
    const row = await queryOne<any>(
        "SELECT id, account_id, provider_id, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ? AND (status IS NULL OR status = 'active')) ORDER BY created_at ASC LIMIT 1",
        [ctx.workspaceId, ctx.userId],
    );
    if (!row?.account_id) return null;
    return { id: String(row.id), account_id: String(row.account_id), provider_id: row.provider_id ? String(row.provider_id) : null, name: row.account_name ?? null };
}

export async function requireOwnAccount(ctx: CrmContext): Promise<CareerAccount> {
    const acc = await ownAccount(ctx);
    if (!acc) throw noAccount();
    return acc;
}

/** How many LinkedIn calls the account has left today under the shared cap (0 when used up). */
export async function callsLeft(unipileAccountId: string): Promise<number> {
    return Math.max(0, accountCallCap() - (await usedToday(unipileAccountId, "shared")));
}

/** Turns the budget and rate-limit errors into the answers the person sees; anything else is rethrown as it is. */
export function linkedinFailure(err: unknown): unknown {
    if (err instanceof LinkedInBudgetExhausted) return budgetUsed();
    if (err instanceof LinkedInRateLimited) return slowDown();
    return err;
}

export const realCareerLinkedIn: CareerLinkedInFactory = (account) => {
    const acc = encodeURIComponent(account.account_id);
    const call = async <T>(fn: () => Promise<T>): Promise<T> => {
        await spendCall(account.account_id);
        try {
            return await fn();
        } catch (err) {
            throw classifyUnipileError(err);
        }
    };
    const search = (body: Record<string, unknown>, cursor: string | null, limit: number) =>
        call(() => {
            const params = new URLSearchParams({ account_id: account.account_id, limit: String(limit) });
            if (cursor) params.set("cursor", cursor);
            return unipileFetch(`/api/v1/linkedin/search?${params.toString()}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        });
    return {
        searchJobs: async (body, cursor, limit = 25) => {
            const res: any = await search(body, cursor, limit);
            const items = (Array.isArray(res?.items) ? res.items : []).map(parseJobItem).filter(Boolean) as JobCard[];
            return { items, cursor: typeof res?.cursor === "string" && res.cursor ? res.cursor : null };
        },
        getJob: async (id) => parseJobDetail(await call(() => unipileFetch(`/api/v1/linkedin/jobs/${encodeURIComponent(id)}?account_id=${acc}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }))),
        getCompany: async (id) => parseCompany(await call(() => unipileFetch(`/api/v1/linkedin/company/${encodeURIComponent(id)}?account_id=${acc}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }))),
        searchPeople: async (body, limit = 10) => {
            const res: any = await search(body, null, limit);
            return (Array.isArray(res?.items) ? res.items : []).map(parsePerson).filter(Boolean) as PersonCard[];
        },
        lookup: async (type, keywords) => {
            const params = new URLSearchParams({ account_id: account.account_id, type, limit: "20", keywords: keywords.trim().slice(0, 80) });
            return parseParameterItems(await call(() => unipileFetch(`/api/v1/linkedin/search/parameters?${params.toString()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })));
        },
        ownProfile: async () => {
            let providerId = account.provider_id;
            if (!providerId) {
                const me: any = await call(() => unipileFetch(`/api/v1/users/me?account_id=${acc}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }));
                providerId = typeof me?.provider_id === "string" ? me.provider_id : null;
                if (!providerId) throw new CrmError(503, "unavailable", "Could not read your LinkedIn profile right now, please try again");
            }
            return parseOwnProfile(await call(() => unipileFetch(`/api/v1/users/${encodeURIComponent(providerId!)}?linkedin_sections=*&account_id=${acc}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })));
        },
    };
};
