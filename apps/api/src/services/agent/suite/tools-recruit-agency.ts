/**
 * Xupy tools for Recruit's agency mode (migration 121). Offered only when the workspace has RECRUITER_SUITE on AND agency mode on (applyAgencyFlag);
 * run only with the suite on (recruitToolAllowed) and refused by the services when agency mode is off. Reads and drafts only:
 *   list_recruit_clients        the agency's clients with open jobs, placements and fee terms
 *   draft_recruit_client        creates a client as a PROSPECT after the person presses Confirm on a card (a similar client is named in the answer)
 *   submission_note_facts       the facts to write a shortlist submission note from (the model drafts in chat; nothing is saved or shared)
 *   find_hiring_companies       companies hiring now, from the workspace's own Daily ICP leads (NO LinkedIn call; the LinkedIn jobs search is a button
 *                               on the Find clients page)
 *   placements_summary          placements and fees per month, client and recruiter
 * None of them calls LinkedIn, sends, shares a link, moves a candidate or records a placement.
 */
import { z } from "zod";
import { agencyModeOn } from "../../recruit/agency-mode.js";
import { createClient, listClients } from "../../recruit/clients.service.js";
import { hiringFromDailyLeads } from "../../recruit/bd.service.js";
import { placementSummary } from "../../recruit/placements.service.js";
import { getShortlist } from "../../recruit/shortlists.service.js";
import { getCandidate, getJob } from "../../recruit/jobs.service.js";
import { stageLabel } from "../../recruit/agency-stages.js";
import { AGENCY_TOOL_NAMES } from "./tools-recruit.js";
import { asNotFound, clip, untrusted, type SuiteTool } from "./kit.js";
import { crmCtx } from "./tools-crm.js";

const id = z.string().min(1).max(64);
const AGENCY_SET: ReadonlySet<string> = new Set(AGENCY_TOOL_NAMES);
const nameOf = (def: any): string => String(def?.function?.name ?? def?.name ?? "");

async function svc<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

/** The tool list for one request: the agency tools only for a workspace in agency mode (one settings lookup, only when the Recruit suite is on). */
export async function applyAgencyFlag<T>(defs: T[], workspaceId: string | null | undefined): Promise<T[]> {
    if (!defs.some((d) => AGENCY_SET.has(nameOf(d)))) return defs;
    if (await agencyModeOn(workspaceId).catch(() => false)) return defs;
    return defs.filter((d) => !AGENCY_SET.has(nameOf(d)));
}

const LIST = z.object({ q: z.string().max(120).optional(), status: z.enum(["prospect", "active", "paused", "inactive"]).optional() }).strict();
export const listRecruitClientsTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "list_recruit_clients", title: "Clients", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the recruitment agency's clients (Recruit agency mode): open jobs, placements, fee terms, guarantee, owner. Optional search text and status.",
    schema: LIST,
    async run(a, ctx) {
        const clients = await svc(() => listClients(crmCtx(ctx), a));
        return {
            result: untrusted({
                ok: true,
                clients: clients.slice(0, 40).map((c) => ({
                    id: c.id, name: clip(c.name, 120), status: c.status, open_jobs: c.jobs.open, jobs: c.jobs.total, placements: c.placements,
                    fee: c.fee.type === "percent" ? `${c.fee.percent}% of first year salary` : c.fee.type === "fixed" ? `${c.fee.fixed} ${c.fee.currency ?? ""}`.trim() : "not set",
                    guarantee_days: c.guarantee_days, owner_is_you: c.owner_id === ctx.userId, open_url: `/recruit/clients/${c.id}`,
                })),
            }),
        };
    },
};

const DRAFT = z
    .object({
        name: z.string().trim().min(1).max(200),
        website: z.string().max(500).optional(),
        fee_type: z.enum(["percent", "fixed"]).optional(),
        fee_percent: z.number().gt(0).max(100).optional(),
        fee_fixed: z.number().min(0).max(1_000_000_000).optional(),
        fee_currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
        guarantee_days: z.number().int().min(0).max(730).optional(),
        notes: z.string().max(4000).optional(),
    })
    .strict();
export const draftRecruitClientTool: SuiteTool<z.infer<typeof DRAFT>> = {
    name: "draft_recruit_client", title: "Client drafted", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Add client", pendingTitle: "Add this client?",
    description:
        "Add a client company to the recruitment agency as a PROSPECT from what the person said: name, website, fee terms (a percentage of the first year's salary, or a fixed fee with its currency), guarantee days, notes. The person confirms on a card first. Nobody is contacted.",
    schema: DRAFT,
    confirm: () => "Adding a client puts it in the agency's client list, owned by you.",
    async preflight(a) {
        return {
            summary: `Add the client "${clip(a.name, 100)}" as a prospect`,
            details: [
                { label: "Website", value: a.website || "Not set" },
                { label: "Fee", value: a.fee_type === "percent" && a.fee_percent ? `${a.fee_percent}% of first year salary` : a.fee_type === "fixed" && a.fee_fixed ? `${a.fee_fixed} ${a.fee_currency ?? ""}`.trim() : "Not set" },
                ...(a.guarantee_days !== undefined ? [{ label: "Guarantee", value: `${a.guarantee_days} days` }] : []),
            ],
            openUrl: "/recruit/clients",
        };
    },
    async run(a, ctx) {
        const { client, similar } = await svc(() => createClient(crmCtx(ctx), { ...a, status: "prospect", fee_type: a.fee_type ?? null }));
        return {
            result: { ok: true, client: { id: client.id, name: client.name, status: client.status }, similar_clients: similar.map((s) => ({ name: s.name, match: s.match })), note: similar.length ? "A colleague already has a client that looks the same. Tell the person." : undefined },
            action: { summary: clip(client.name, 120), entity: null, openUrl: `/recruit/clients/${client.id}`, undo: null, noActivity: true },
        };
    },
};

const NOTE = z.object({ shortlist_id: id, candidate_id: id }).strict();
export const submissionNoteFactsTool: SuiteTool<z.infer<typeof NOTE>> = {
    name: "submission_note_facts", title: "Submission note facts", tier: "T0", effect: "read", minRole: "viewer",
    description:
        "The facts to draft a short submission note that presents a candidate on a shortlist to the client: their current role, the job's must-haves they meet with evidence, years, location. Write the draft yourself from these facts only (2 to 4 sentences, no contact details, they/them, no dashes). Nothing is saved or shared: the person pastes it on the shortlist and shares the link.",
    schema: NOTE,
    async run(a, ctx) {
        const list = await svc(() => getShortlist(crmCtx(ctx), a.shortlist_id));
        const item = list.items.find((i) => i.candidate.id === a.candidate_id);
        if (!item) throw asNotFound({ status: 404, message: "Candidate on this shortlist not found" });
        const c = await svc(() => getCandidate(crmCtx(ctx), a.candidate_id));
        const job = await svc(() => getJob(crmCtx(ctx), c.job_id));
        return {
            result: untrusted({
                ok: true,
                candidate: { first_name: clip(c.name.split(" ")[0], 60), headline: clip(c.headline, 200), current: [c.current_title, c.current_company].filter(Boolean).join(" at "), location: c.location, stage: stageLabel(c.stage), years: c.fit?.years ?? null },
                meets: (c.fit?.met ?? []).slice(0, 6).map((m) => ({ requirement: m.requirement, where: m.where })),
                not_found_on_profile: c.fit?.missing ?? [],
                job: { title: clip(job.title, 120), client: job.client?.name ?? null },
                current_note: item.note,
                open_url: `/recruit/jobs/${job.id}?tab=shortlists&shortlist=${list.id}`,
            }),
        };
    },
};

const FIND = z.object({ q: z.string().max(120).optional(), days: z.number().int().min(1).max(90).optional() }).strict();
export const findHiringCompaniesTool: SuiteTool<z.infer<typeof FIND>> = {
    name: "find_hiring_companies", title: "Hiring companies", tier: "T0", effect: "read", minRole: "viewer",
    description:
        "Companies that are hiring now, with the roles and their likely hiring managers, from the workspace's own Daily ICP leads (no LinkedIn call). Optional text filter and how many days back. For a live LinkedIn jobs search the person opens Find clients and presses Search.",
    schema: FIND,
    async run(a, ctx) {
        const r = await svc(() => hiringFromDailyLeads(crmCtx(ctx), a));
        return {
            result: untrusted({
                ok: true,
                daily_icp_sheets: r.sheets,
                companies: r.companies.slice(0, 25).map((c) => ({ name: clip(c.name, 120), roles: c.roles.slice(0, 5).map((x) => clip(x.title, 120)), hiring_managers: c.people.slice(0, 3).map((p) => ({ name: clip(p.name, 120), headline: clip(p.headline, 160) })), already_a_client: !!c.client })),
                note: r.sheets ? undefined : "This workspace has no Daily ICP leads list yet, so there is nothing to read. The person can search LinkedIn jobs on the Find clients page.",
                open_url: "/recruit/find-clients",
            }),
        };
    },
};

const SUMMARY = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();
export const placementsSummaryTool: SuiteTool<z.infer<typeof SUMMARY>> = {
    name: "placements_summary", title: "Placements", tier: "T0", effect: "read", minRole: "viewer",
    description: "The agency's placements and fees: totals (paid and not yet paid), per start month, per client and per recruiter. Each currency is counted on its own. Optional date range of start dates.",
    schema: SUMMARY,
    async run(a, ctx) {
        const s = await svc(() => placementSummary(crmCtx(ctx), a));
        return { result: untrusted({ ok: true, ...s, by_client: s.by_client.slice(0, 15), by_month: s.by_month.slice(-12), open_url: "/recruit/placements" }) };
    },
};

export const AGENCY_TOOLS: SuiteTool<any>[] = [listRecruitClientsTool, draftRecruitClientTool, submissionNoteFactsTool, findHiringCompaniesTool, placementsSummaryTool];
