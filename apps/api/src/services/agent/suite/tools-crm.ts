/** Agent tools for the CRM. Calls go through the CRM services as the person in the chat (role rules, hidden records and 404s apply). */
import { z } from "zod";
import { personInWorkspace, companyInWorkspace, type CrmContext } from "../../crm/common.js";
import { createDeal, getDeal, listDeals, listPipelines, moveDeal } from "../../crm/deals.service.js";
import { listCompanies, listPeople, getPerson, updatePerson } from "../../crm/people.service.js";
import { loadOutreach, statusLabel } from "../../crm/outreach-summary.js";
import { recordActivity } from "../../activity.service.js";
import { defaultHref } from "../../search-index.service.js";
import { AGENT_NAME, asNotFound, clip, errorResult, ToolNotFound, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

export const crmCtx = (c: SuiteCtx): CrmContext => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer") });

const id = z.string().min(1).max(64);
const money = (v: any, cur: string) => (v === null || v === undefined ? "no value" : `${Number(v).toLocaleString("en-US")} ${cur}`);

async function crm<T>(fn: () => Promise<T>, _what?: string): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

const personLine = (p: any) => ({
    id: p.id, name: clip(p.full_name, 120), headline: clip(p.headline, 160) || null, company: clip(p.company?.name ?? p.company_name, 100) || null,
    location: clip(p.location, 80) || null, email: p.primary_email ?? null, owner_user_id: p.owner_user_id ?? null, last_interaction: p.last_interaction_at ?? null,
    leads: p.lead_count, outreach_status: p.outreach ? statusLabel(p.outreach.status) : undefined, href: defaultHref("person", p.id),
});

// ------------------------------------------------------------------------------------------------ reads

const SEARCH = z.object({
    query: z.string().trim().min(1).max(100),
    types: z.array(z.enum(["person", "company", "deal"])).max(3).optional(),
    limit: z.number().int().min(1).max(15).default(8),
}).strict();

export const searchCrmTool: SuiteTool<z.infer<typeof SEARCH>> = {
    name: "search_crm", title: "CRM search", tier: "T0", effect: "read", minRole: "viewer",
    description: "Search people, companies and deals by name or words (people: name, headline, company; deals: title). Returns ids to use with get_person, update_person or move_deal.",
    schema: SEARCH,
    async run(a, ctx) {
        const c = crmCtx(ctx);
        const types = a.types ?? ["person", "company", "deal"];
        const out: Record<string, unknown> = {};
        if (types.includes("person")) {
            const r = await listPeople(c, { filters: { q: a.query }, limit: a.limit, include_outreach: true });
            out.people = { total: r.total, items: r.items.map(personLine) };
        }
        if (types.includes("company")) {
            const r: any = await listCompanies(c, { filters: { q: a.query }, limit: a.limit });
            out.companies = { total: r.total, items: r.items.map((x: any) => ({ id: x.id, name: clip(x.name, 120), domain: x.domain ?? null, industry: x.industry ?? null, href: defaultHref("company", x.id) })) };
        }
        if (types.includes("deal")) {
            const r = await listDeals(c, { q: a.query });
            out.deals = { total: r.items.length, items: r.items.slice(0, a.limit).map((d) => ({ id: d.id, title: clip(d.title, 120), status: d.status, value: d.value, currency: d.currency, person: d.person_name ?? null, company: d.company_name ?? null })) };
        }
        return { result: { ok: true, ...untrusted(out) } };
    },
};

const GET_PERSON = z.object({ person_id: id }).strict();
export const getPersonTool: SuiteTool<z.infer<typeof GET_PERSON>> = {
    name: "get_person", title: "Person", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read one person: profile fields, custom properties, tags, deals and their outreach status (the furthest-along lead, the campaigns, messages sent, last activity).",
    schema: GET_PERSON,
    async run(a, ctx) {
        const c = crmCtx(ctx);
        const p: any = await crm(() => getPerson(c, a.person_id), "That person");
        const outreach = (await loadOutreach(c.workspaceId, { personIds: [p.id] })).get(p.id) ?? null;
        return {
            result: {
                ok: true,
                ...untrusted({
                    person: { ...personLine({ ...p, outreach }), tags: (p.tags ?? []).map((t: any) => t.name), properties: p.properties, source: p.source },
                    outreach: outreach && {
                        status: statusLabel(outreach.status), lead_count: outreach.lead_count, messages_sent: outreach.messages_sent, last_activity_at: outreach.last_activity_at, last_activity: outreach.last_activity_label,
                        campaigns: outreach.campaigns.slice(0, 10).map((x) => ({ name: x.name ?? x.sheet_name, status: statusLabel(x.status) })),
                    },
                    deals: (p.deals ?? []).slice(0, 10).map((d: any) => ({ id: d.id, title: clip(d.title, 100), stage: d.stage_name, status: d.status, value: d.value, currency: d.currency })),
                }),
            },
        };
    },
};

const LIST_DEALS = z.object({
    status: z.enum(["open", "won", "lost"]).optional(), pipeline_id: id.optional(), person_id: id.optional(), company_id: id.optional(),
    q: z.string().trim().max(100).optional(), limit: z.number().int().min(1).max(30).default(15),
}).strict();
export const listDealsTool: SuiteTool<z.infer<typeof LIST_DEALS>> = {
    name: "list_deals", title: "Deals", tier: "T0", effect: "read", minRole: "viewer",
    description: "List deals, newest change first, with their stage. Filter by status, pipeline, person, company or words in the title.",
    schema: LIST_DEALS,
    async run(a, ctx) {
        const r = await crm(() => listDeals(crmCtx(ctx), { status: a.status, pipeline_id: a.pipeline_id, person_id: a.person_id, company_id: a.company_id, q: a.q }), "That record");
        const stages = new Map((await listPipelines(crmCtx(ctx))).flatMap((p) => p.stages.map((s) => [s.id, s.name] as const)));
        return {
            result: { ok: true, total: r.items.length, ...untrusted({ deals: r.items.slice(0, a.limit).map((d) => ({ id: d.id, title: clip(d.title, 120), stage: stages.get(d.stage_id) ?? null, stage_id: d.stage_id, status: d.status, value: d.value, currency: d.currency, expected_close: d.expected_close, person: d.person_name, company: d.company_name })) }) },
        };
    },
};

export const listPipelinesTool: SuiteTool<Record<string, never>> = {
    name: "list_pipelines", title: "Pipelines", tier: "T0", effect: "read", minRole: "viewer",
    description: "List deal pipelines with their stages (id, name, kind open/won/lost). Needed to pick a stage for create_deal or move_deal.",
    schema: z.object({}).strict() as any,
    async run(_a, ctx) {
        const pipelines = await listPipelines(crmCtx(ctx));
        return { result: { ok: true, pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, default: p.is_default, stages: p.stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind })) })) } };
    },
};

// ------------------------------------------------------------------------------------------------ writes

const UPDATE_PERSON = z.object({
    person_id: id,
    headline: z.string().max(500).nullable().optional(),
    location: z.string().max(255).nullable().optional(),
    primary_email: z.string().max(255).nullable().optional(),
    owner_user_id: z.string().max(255).nullable().optional().describe("A member's user id, or null to clear the owner"),
    company_id: id.nullable().optional(),
    properties: z.record(z.unknown()).optional().describe("Custom property values by property id"),
}).strict();

/** Changing a field to empty clears what is there: that waits for the person to confirm. */
const clears = (a: z.infer<typeof UPDATE_PERSON>) =>
    ["headline", "location", "primary_email", "owner_user_id", "company_id"].filter((k) => (a as any)[k] === null || (a as any)[k] === "").concat(
        Object.entries(a.properties ?? {}).filter(([, v]) => v === null || v === "").map(([k]) => `property ${k}`),
    );

export const updatePersonTool: SuiteTool<z.infer<typeof UPDATE_PERSON>> = {
    name: "update_person", title: "Person updated", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Clear fields", pendingTitle: "Clear these fields?", destructive: true,
    description: "Update CRM fields of a person: headline, location, email, owner, company or custom properties. Setting a field to null or empty clears it and waits for the person to confirm on a card.",
    schema: UPDATE_PERSON,
    confirm: (a) => (clears(a).length ? `This clears ${clears(a).join(", ")}.` : null),
    async preflight(a, ctx) {
        const p: any = await crm(() => getPerson(crmCtx(ctx), a.person_id), "That person");
        return { summary: `Clear ${clears(a).join(", ")} on ${clip(p.full_name, 80)}`, entity: { type: "person", id: p.id, label: p.full_name }, openUrl: defaultHref("person", p.id), details: [{ label: "Fields", value: clears(a).join(", ") }] };
    },
    async run(a, ctx) {
        const c = crmCtx(ctx);
        const before: any = await crm(() => getPerson(c, a.person_id), "That person");
        const input: any = {};
        const undoSet: any = {};
        for (const k of ["headline", "location", "primary_email", "owner_user_id"] as const) {
            if (a[k] !== undefined) { input[k] = a[k]; undoSet[k] = before[k] ?? null; }
        }
        if (a.company_id !== undefined) { input.company_id = a.company_id; undoSet.company_id = before.company?.id ?? null; }
        if (a.properties && Object.keys(a.properties).length) {
            input.properties = a.properties;
            undoSet.properties = Object.fromEntries(Object.keys(a.properties).map((k) => [k, before.properties?.[k] ?? null]));
        }
        if (Object.keys(input).length === 0) return { result: { ok: false, error: "Nothing to change. Say which field to update." } };
        const after: any = await crm(() => updatePerson(c, a.person_id, input, ctx.log), "That person");
        const fields = Object.keys(input);
        return {
            result: { ok: true, person: personLine(after), changed: fields },
            action: {
                summary: `${clip(after.full_name, 80)}: updated ${fields.join(", ")}`, entity: { type: "person", id: after.id, label: after.full_name }, openUrl: defaultHref("person", after.id),
                undo: { type: "person_restore", person_id: after.id, set: undoSet, expect: Object.fromEntries(Object.keys(undoSet).filter((k) => k !== "properties").map((k) => [k, k === "company_id" ? after.company?.id ?? null : after[k] ?? null])) },
            },
        };
    },
};

const NOTE = z.object({ entity_type: z.enum(["person", "company", "deal"]), entity_id: id, note: z.string().trim().min(1).max(2000) }).strict();
export const addCrmNoteTool: SuiteTool<z.infer<typeof NOTE>> = {
    name: "add_crm_note", title: "Note added", tier: "T1", effect: "internal_write", minRole: "member",
    description: "Add a note to a person, company or deal timeline. Write only what the person asked you to note.",
    schema: NOTE,
    async run(a, ctx) {
        const c = crmCtx(ctx);
        let label = "";
        if (a.entity_type === "person") label = ((await crm(() => personInWorkspace(c.workspaceId, a.entity_id), "That record")) as any).full_name;
        else if (a.entity_type === "company") label = ((await crm(() => companyInWorkspace(c.workspaceId, a.entity_id), "That record")) as any).name;
        else label = (await crm(() => getDeal(c, a.entity_id), "That record")).title;
        // The note is the person's own statement, so it is a note_added event by them; the agent_applied event says it was typed through the agent.
        const ev = await recordActivity(null, {
            workspace_id: c.workspaceId, actor_type: "user", actor_id: c.userId, entity: { type: a.entity_type, id: a.entity_id }, action: "note_added",
            payload: { kind: "note", text: a.note, via: AGENT_NAME }, source: "agent_note", source_ref: `${a.entity_type}:${a.entity_id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        });
        return {
            result: { ok: true, event_id: ev.id },
            action: { summary: `Note on ${clip(label, 80)}: ${clip(a.note, 100)}`, entity: { type: a.entity_type, id: a.entity_id, label }, openUrl: a.entity_type === "deal" ? "/crm/deals" : defaultHref(a.entity_type, a.entity_id) },
        };
    },
};

const CREATE_DEAL = z.object({
    title: z.string().trim().min(1).max(255), pipeline_id: id.optional(), stage_id: id.optional(), person_id: id.optional(), company_id: id.optional(),
    value: z.number().min(0).max(1e11).optional(), currency: z.string().length(3).optional(), expected_close: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    owner_user_id: z.string().max(255).optional(),
}).strict();
export const createDealTool: SuiteTool<z.infer<typeof CREATE_DEAL>> = {
    name: "create_deal", title: "Deal created", tier: "T1", effect: "internal_write", minRole: "member",
    description: "Create a deal in a pipeline (the default pipeline and first open stage when you give none), optionally linked to a person and a company.",
    schema: CREATE_DEAL,
    async run(a, ctx) {
        const deal = await crm(() => createDeal(crmCtx(ctx), a as any, ctx.log), "That record");
        return {
            result: { ok: true, deal: { id: deal.id, title: deal.title, status: deal.status, value: deal.value, currency: deal.currency } },
            action: {
                summary: `${clip(deal.title, 100)} (${money(deal.value, deal.currency)})`, entity: { type: "deal", id: deal.id, label: deal.title }, openUrl: "/crm/deals",
                also: [...(deal.person_id ? [{ type: "person", id: deal.person_id }] : []), ...(deal.company_id ? [{ type: "company", id: deal.company_id }] : [])],
                undo: { type: "deal_delete", deal_id: deal.id },
            },
        };
    },
};

const MOVE_DEAL = z.object({ deal_id: id, stage_id: id, lost_reason: z.string().max(500).optional() }).strict();
async function stageOf(ctx: SuiteCtx, stageId: string) {
    const stage = (await listPipelines(crmCtx(ctx))).flatMap((p) => p.stages.map((s) => ({ ...s, pipeline_name: p.name }))).find((s) => s.id === stageId);
    if (!stage) throw new ToolNotFound("That stage");
    return stage;
}
export const moveDealTool: SuiteTool<z.infer<typeof MOVE_DEAL>> = {
    name: "move_deal", title: "Deal moved", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Mark as lost", pendingTitle: "Mark this deal as lost?", destructive: true,
    description: "Move a deal to another stage of its own pipeline. Moving to a lost stage closes the deal and waits for the person to confirm on a card.",
    schema: MOVE_DEAL,
    async confirm(a, ctx) {
        return (await stageOf(ctx, a.stage_id)).kind === "lost" ? "Marking a deal as lost closes it." : null;
    },
    async preflight(a, ctx) {
        const deal = await crm(() => getDeal(crmCtx(ctx), a.deal_id), "That deal");
        const stage = await stageOf(ctx, a.stage_id);
        return { summary: `Move "${clip(deal.title, 80)}" to ${stage.name} (lost)`, entity: { type: "deal", id: deal.id, label: deal.title }, openUrl: "/crm/deals", details: [{ label: "Reason", value: a.lost_reason ?? "None given" }] };
    },
    async run(a, ctx) {
        const c = crmCtx(ctx);
        const before = await crm(() => getDeal(c, a.deal_id), "That deal");
        const stage = await stageOf(ctx, a.stage_id);
        const after = await crm(() => moveDeal(c, a.deal_id, { stage_id: a.stage_id, lost_reason: a.lost_reason }, ctx.log), "That deal");
        const moved = after.stage_id !== before.stage_id;
        return {
            result: { ok: true, moved, deal: { id: after.id, title: after.title, stage: stage.name, status: after.status } },
            action: moved ? {
                summary: `${clip(after.title, 90)} moved to ${stage.name}`, entity: { type: "deal", id: after.id, label: after.title }, openUrl: "/crm/deals",
                undo: { type: "deal_move_back", deal_id: after.id, from_stage_id: before.stage_id, expect_stage_id: after.stage_id },
            } : undefined,
        };
    },
};

export const CRM_TOOLS: SuiteTool<any>[] = [searchCrmTool, getPersonTool, listDealsTool, listPipelinesTool, updatePersonTool, addCrmNoteTool, createDealTool, moveDealTool];
export { errorResult };
