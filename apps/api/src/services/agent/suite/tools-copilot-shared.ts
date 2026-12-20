/**
 * Helpers shared by Pluto's creation, edit and analysis tools (tools-copilot-*.ts).
 *   - the plan step reference "@step:N" (a later step uses what an earlier step created)
 *   - the mode of a domain (ask first or suggest) and "was this created by Pluto"
 *   - the sender accounts a person may use (their own, active, in this workspace)
 *   - the effect of a LinkedIn import on the sender's daily import limit
 */
import { z } from "zod";
import { COPILOT_DOMAIN_LABELS, type CopilotDomain } from "../../../lib/copilot.js";
import { loadSettings } from "../../copilot/settings.service.js";
import type { Db } from "../../business-profile/profile.service.js";
import { dbOf, ToolNotFound, ToolRefused, type SuiteCtx } from "./kit.js";

export const STEP_REF_RE = /^@step:(\d{1,2})$/;
/** An id, or a reference to what an earlier step of the same plan creates. */
export const refId = z.string().min(1).max(64).regex(/^(@step:\d{1,2}|[A-Za-z0-9_-]{1,64})$/, "must be an id or an @step:N reference");
export const plainId = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]{1,64}$/, "must be an id");

export const db = (ctx: SuiteCtx) => dbOf(ctx) as unknown as Db;

/** Why an edit must wait for a Confirm card, or null when Pluto may do it now (it is undoable from the ledger card). */
export async function askFirstReason(ctx: SuiteCtx, domain: CopilotDomain, target?: { type: string; id: string }): Promise<string | null> {
    const s = await loadSettings(db(ctx), ctx.workspaceId);
    if (s.modes[domain] === "ask") return `${s.name} is set to ask first for ${COPILOT_DOMAIN_LABELS[domain].toLowerCase()}.`;
    if (target && !(await isAiCreated(ctx, target.type, target.id))) return `This was not created by ${s.name}, so it asks before changing it.`;
    return null;
}

export async function isAiCreated(ctx: SuiteCtx, type: string, id: string): Promise<boolean> {
    try {
        const r = await dbOf(ctx).queryOne(`SELECT 1 AS x FROM ai_created_objects WHERE workspace_id = ? AND entity_type = ? AND entity_id = ? LIMIT 1`, [ctx.workspaceId, type, id]);
        return !!r;
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE") return false;
        throw err;
    }
}

export type SenderAccount = { id: string; account_name: string; is_premium: boolean; status: string | null; daily_import_limit: number | null; leads_imported_today: number | null };

/** The person's own active LinkedIn accounts among `ids`. A foreign, missing, inactive or somebody else's account is the same "not found": no impersonation. */
/** A way to name one of the person's LinkedIn accounts: the app's id, the LinkedIn account id, or its name. */
export const accountRef = z.string().trim().min(1).max(120);

/**
 * Resolves each reference to one of the caller's own connected accounts in this workspace. A reference may be the app's account id, the
 * LinkedIn account id (what the connection screen shows) or the account's name (case does not matter; it must be unique). The people
 * typing to Pluto do not know internal ids, and Pluto had no way to list them, so asking for an id was a dead end.
 */
export async function ownedAccounts(ctx: SuiteCtx, refs: string[]): Promise<SenderAccount[]> {
    const unique = [...new Set(refs.map((r) => String(r).trim()))].filter(Boolean);
    if (unique.length === 0) return [];
    const all = (await dbOf(ctx).query(
        `SELECT id, account_id, account_name, is_premium, status, daily_import_limit, leads_imported_today FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ?)`,
        [ctx.workspaceId, ctx.userId],
    )) as any[];
    const resolved: any[] = [];
    for (const ref of unique) {
        const lower = ref.toLowerCase();
        let r = all.find((x) => x.id === ref) ?? all.find((x) => x.account_id && x.account_id === ref);
        if (!r) {
            const byName = all.filter((x) => String(x.account_name ?? "").trim().toLowerCase() === lower);
            if (byName.length > 1) throw new ToolRefused(`Several of the person's accounts are called "${ref}". Use the id of one of them (get_setup lists them).`, "invalid");
            r = byName[0];
        }
        if (!r || (r.status && r.status !== "active")) throw new ToolNotFound("LinkedIn account");
        if (!resolved.includes(r)) resolved.push(r);
    }
    return resolved.map((r) => ({ id: r.id, account_name: r.account_name, is_premium: !!r.is_premium, status: r.status ?? null, daily_import_limit: r.daily_import_limit == null ? null : Number(r.daily_import_limit), leads_imported_today: r.leads_imported_today == null ? null : Number(r.leads_imported_today) }));
}

/** What an import of `target` leads from LinkedIn means for the sender: shown in the plan and on the card, never started by Pluto. */
export function importEffect(accounts: SenderAccount[], target: number): { line: string; days: number | null } {
    const limits = accounts.map((a) => a.daily_import_limit).filter((n): n is number => typeof n === "number" && n > 0);
    const perDay = limits.reduce((a, b) => a + b, 0);
    if (perDay <= 0) return { line: `Up to ${target} leads would be pulled from LinkedIn when you press Import. The sender's own daily import limit applies.`, days: null };
    const days = Math.ceil(target / perDay);
    return { line: `Up to ${target} leads would be pulled from LinkedIn when you press Import. The sender account${accounts.length > 1 ? "s" : ""} can import ${perDay} a day, so it takes about ${days} day${days === 1 ? "" : "s"}.`, days };
}

export const LINKEDIN_SOURCES = ["linkedin_search", "sales_navigator", "linkedin_url_search", "post_engagers"] as const;
export const isLinkedinSource = (t: string) => (LINKEDIN_SOURCES as readonly string[]).includes(t);

export const campaignHref = (id: string) => `/campaigndetails?id=${id}`;
export const sheetHref = (id: string) => `/lists/${id}`;
export const templateHref = (id: string) => `/templates?template=${id}`;

export const linkedinUrl = z.string().trim().max(1900).refine((u) => {
    try {
        const x = new URL(u);
        return x.protocol === "https:" && /(^|\.)linkedin\.com$/i.test(x.hostname);
    } catch {
        return false;
    }
}, "must be an https linkedin.com link");
