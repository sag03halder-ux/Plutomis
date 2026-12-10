/**
 * The Career actions that talk to LinkedIn, shared by the routes and the Xupy tools so both follow the same rules: the person's own account only, the
 * shared per-account daily cap, a burst guard per person, and nothing that writes to LinkedIn.
 */
import { CrmError, badRequest, requireWrite, type CrmContext } from "../crm/common.js";
import { toUnipileJobSearch, type JobFilters } from "./filters.js";
import { budgetUsed, callsLeft, linkedinFailure, requireOwnAccount, slowDown, type CareerAccount, type CareerLinkedIn, type CareerLinkedInFactory } from "./linkedin.js";
import { rankPeople, searchesFor } from "./people.js";
import { appRow, profileOf, profileRow, saveFoundPeople, setCompanyLinkedInId, trackedByLinkedInId, upsertJobs, type Contact } from "./store.js";
import type { JobCard } from "./parse.js";

/** Keeps a burst of clicks from turning into a burst of LinkedIn calls or model calls: per person, in this process. */
export class Burst {
    private hits = new Map<string, number[]>();
    constructor(private limit: number, private windowMs: number) {}
    allow(key: string, now = Date.now()): boolean {
        const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
        if (recent.length >= this.limit) {
            this.hits.set(key, recent);
            return false;
        }
        recent.push(now);
        this.hits.set(key, recent);
        return true;
    }
    reset() {
        this.hits.clear();
    }
}
/** 20 LinkedIn lookups per person per 10 minutes, whatever starts them (pages or Xupy). */
export const linkedinBurst = new Burst(20, 10 * 60 * 1000);
/** 30 AI drafts per person per hour. */
export const aiBurst = new Burst(30, 60 * 60 * 1000);

export function burstLinkedIn(ctx: CrmContext) {
    if (!linkedinBurst.allow(`${ctx.workspaceId}:${ctx.userId}`)) throw new CrmError(429, "rate_limited", "That is a lot of LinkedIn lookups in a few minutes. Wait a little and try again: it keeps your account safe.");
}
export function burstAi(ctx: CrmContext) {
    if (!aiBurst.allow(`${ctx.workspaceId}:${ctx.userId}`)) throw new CrmError(429, "rate_limited", "Too many AI drafts this hour, try again later");
}

/** A LinkedIn client for the person's own account, after the burst check. */
export async function linkedinFor(ctx: CrmContext, factory: CareerLinkedInFactory): Promise<{ account: CareerAccount; li: CareerLinkedIn }> {
    const account = await requireOwnAccount(ctx);
    burstLinkedIn(ctx);
    return { account, li: factory(account) };
}

/** The first LinkedIn id for a place or company named in plain words (1 call), or null. */
export async function lookupFirst(ctx: CrmContext, type: "LOCATION" | "COMPANY", q: string, factory: CareerLinkedInFactory): Promise<{ id: string; label: string } | null> {
    const { li } = await linkedinFor(ctx, factory);
    return (await li.lookup(type, q))[0] ?? null;
}

export type FoundJob = JobCard & { application_id: string | null; application_stage: string | null };

/** One LinkedIn job search (1 call). The cards are kept so they can be opened and tracked; tracked ones say so. */
export async function searchJobs(ctx: CrmContext, filters: JobFilters, cursor: string | null, factory: CareerLinkedInFactory, limit = 25): Promise<{ items: FoundJob[]; next_cursor: string | null }> {
    const { li } = await linkedinFor(ctx, factory);
    const { items, cursor: next } = await li.searchJobs(toUnipileJobSearch(filters), cursor, limit);
    await upsertJobs(ctx, items, "search");
    const tracked = await trackedByLinkedInId(ctx, items.map((i) => i.linkedin_job_id));
    return { items: items.map((i) => ({ ...i, application_id: tracked.get(i.linkedin_job_id)?.id ?? null, application_stage: tracked.get(i.linkedin_job_id)?.stage ?? null })), next_cursor: next };
}

/**
 * The hiring team and warm paths for one card: at most 4 people searches at the company (plus 1 company lookup for a card added by hand). It does not
 * start unless the account has that many calls left today. Stops early on a LinkedIn 429, keeping what it found.
 */
export async function findHiringTeam(ctx: CrmContext, appId: string, factory: CareerLinkedInFactory): Promise<{ contacts: Contact[]; found: number; searches: number; stopped: string | null }> {
    requireWrite(ctx);
    const app = await appRow(ctx, appId);
    const { account, li } = await linkedinFor(ctx, factory);
    const profile = profileOf(await profileRow(ctx));
    let companyId: string | null = app.company_linkedin_id ?? null;
    const schools = profile.linkedin?.education.map((e) => e.school) ?? [];
    const plan = (cid: string) => searchesFor(cid, { jobTitle: app.title, schools });
    const needed = (companyId ? 0 : 1) + plan("0").length;
    if ((await callsLeft(account.account_id)) < needed) throw budgetUsed();
    if (!companyId) {
        if (!app.company_name) throw badRequest("Add the company name to the card first");
        const hits = await li.lookup("COMPANY", app.company_name);
        companyId = hits[0]?.id ?? null;
        if (!companyId) throw badRequest(`Could not find ${app.company_name} on LinkedIn. Check the company name on the card.`);
        await setCompanyLinkedInId(ctx, String(app.id), companyId);
    }
    const found: Parameters<typeof rankPeople>[0] = [];
    let stopped: string | null = null;
    for (const s of plan(companyId)) {
        try {
            found.push({ key: s.key, people: await li.searchPeople(s.body, s.limit) });
        } catch (err) {
            const mapped: any = linkedinFailure(err);
            if (!(mapped instanceof CrmError)) throw err;
            stopped = mapped.code;
            break;
        }
    }
    if (!found.length && stopped) throw stopped === "linkedin_budget" ? budgetUsed() : slowDown();
    const ranked = rankPeople(found, { jobTitle: app.title, schools, company: app.company_name || "the company" });
    const contacts = await saveFoundPeople(ctx, String(app.id), ranked);
    return { contacts, found: ranked.length, searches: found.length, stopped };
}
