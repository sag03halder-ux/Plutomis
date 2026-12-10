/**
 * Agency mode: placements and fees (migration 121). One placement per candidate placed: start date, first year's salary, the fee (worked out from the
 * client's terms, or typed by a person), the guarantee end (start date plus the client's guarantee days, or typed), and the invoice status as a plain
 * field (not sent, sent, paid). No invoice is made and no payment is taken. Recording a placement moves the candidate to Placed (logged).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { assertMember, badRequest, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { requireAgency, touchClient } from "./clients.service.js";
import { patchCandidate } from "./jobs.service.js";
import { touchPeople } from "./pool-core.js";
import { poolPersonOfCandidate } from "./pool.service.js";
import { viewStage } from "./agency-stages.js";
import { INVOICE_STATUSES, computeFee, guaranteeEnd, summarize, type InvoiceStatus } from "./fees.js";

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const marks = (xs: unknown[]) => xs.map(() => "?").join(",");

export interface PlacementInput {
    start_date?: string;
    salary?: number | null;
    currency?: string | null;
    fee_amount?: number | null;
    guarantee_end?: string | null;
    invoice_status?: InvoiceStatus;
    recruiter_id?: string | null;
    notes?: string | null;
}

export interface PlacementView {
    id: string;
    candidate_id: string;
    candidate_name: string | null;
    job_id: string;
    job_title: string | null;
    client_id: string | null;
    client_name: string | null;
    recruiter_id: string | null;
    start_date: string;
    salary: number | null;
    currency: string | null;
    fee_amount: number | null;
    fee_edited: boolean;
    fee_from_terms: number | null;
    guarantee_end: string | null;
    in_guarantee: boolean;
    invoice_status: InvoiceStatus;
    notes: string | null;
    created_at: string | null;
}

async function namesFor(ctx: CrmContext, rows: any[]) {
    const jobIds = [...new Set(rows.map((r) => String(r.job_id)))];
    const clientIds = [...new Set(rows.map((r) => r.client_id).filter(Boolean).map(String))];
    const jobs = new Map<string, string>();
    const clients = new Map<string, any>();
    if (jobIds.length) for (const j of await query<any>(`SELECT id, title FROM recruit_jobs WHERE workspace_id = ? AND id IN (${marks(jobIds)})`, [ctx.workspaceId, ...jobIds])) jobs.set(String(j.id), String(j.title));
    if (clientIds.length) for (const c of await query<any>(`SELECT id, name, fee_type, fee_percent, fee_fixed FROM recruit_clients WHERE workspace_id = ? AND id IN (${marks(clientIds)})`, [ctx.workspaceId, ...clientIds])) clients.set(String(c.id), c);
    return { jobs, clients };
}

function view(r: any, n: { jobs: Map<string, string>; clients: Map<string, any> }, today = new Date().toISOString().slice(0, 10)): PlacementView {
    const client = r.client_id ? n.clients.get(String(r.client_id)) : null;
    const end = day(r.guarantee_end);
    return {
        id: String(r.id),
        candidate_id: String(r.candidate_id),
        candidate_name: r.candidate_name ?? null,
        job_id: String(r.job_id),
        job_title: n.jobs.get(String(r.job_id)) ?? null,
        client_id: r.client_id ?? null,
        client_name: client ? String(client.name) : r.client_id ? "Deleted client" : null,
        recruiter_id: r.recruiter_id ?? null,
        start_date: day(r.start_date) ?? "",
        salary: num(r.salary),
        currency: r.currency ?? null,
        fee_amount: num(r.fee_amount),
        fee_edited: !!Number(r.fee_edited),
        fee_from_terms: client ? computeFee({ fee_type: client.fee_type, fee_percent: num(client.fee_percent), fee_fixed: num(client.fee_fixed) }, num(r.salary)) : null,
        guarantee_end: end,
        in_guarantee: !!end && end >= today && (day(r.start_date) ?? "") <= today,
        invoice_status: (INVOICE_STATUSES as readonly string[]).includes(r.invoice_status) ? r.invoice_status : "not_sent",
        notes: r.notes ?? null,
        created_at: iso(r.created_at),
    };
}

/**
 * Records (or updates) the placement of a candidate. The fee is the client's terms applied to the salary unless a fee is sent (then it is marked as
 * edited); the guarantee end is the start date plus the client's guarantee days unless one is sent. The candidate moves to Placed.
 */
export async function savePlacement(ctx: CrmContext, candidateId: string, input: PlacementInput) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const c = await queryOne<any>("SELECT id, job_id, name, stage, profile_key FROM recruit_candidates WHERE id = ? AND workspace_id = ? LIMIT 1", [candidateId, ctx.workspaceId]);
    if (!c) throw notFound("Candidate");
    const job = await queryOne<any>("SELECT id, client_id, created_by, salary_currency FROM recruit_jobs WHERE id = ? AND workspace_id = ? LIMIT 1", [c.job_id, ctx.workspaceId]);
    if (!job) throw notFound("Job");
    const client = job.client_id ? await queryOne<any>("SELECT * FROM recruit_clients WHERE id = ? AND workspace_id = ? LIMIT 1", [job.client_id, ctx.workspaceId]) : null;
    const existing = await queryOne<any>("SELECT * FROM recruit_placements WHERE candidate_id = ? AND workspace_id = ? LIMIT 1", [candidateId, ctx.workspaceId]);
    if (input.recruiter_id) await assertMember(ctx.workspaceId, input.recruiter_id);

    const start = input.start_date ?? day(existing?.start_date);
    if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(Date.parse(`${start}T00:00:00Z`))) throw badRequest("Add the start date");
    const salary = input.salary !== undefined ? input.salary : num(existing?.salary);
    const currency = (input.currency !== undefined ? input.currency : existing?.currency ?? client?.fee_currency ?? job.salary_currency ?? null)?.toString().toUpperCase().slice(0, 3) || null;
    const terms = client ? { fee_type: client.fee_type, fee_percent: num(client.fee_percent), fee_fixed: num(client.fee_fixed) } : null;
    let fee: number | null;
    let edited: boolean;
    if (input.fee_amount !== undefined && input.fee_amount !== null) { fee = Math.round(Number(input.fee_amount) * 100) / 100; edited = true; }
    else if (input.fee_amount === null || !existing || !Number(existing.fee_edited)) { fee = computeFee(terms, salary); edited = false; }
    else { fee = num(existing.fee_amount); edited = true; }
    const gEnd = input.guarantee_end !== undefined ? input.guarantee_end : existing && input.start_date === undefined ? day(existing.guarantee_end) : guaranteeEnd(start, num(client?.guarantee_days));
    if (gEnd && gEnd < start) throw badRequest("The guarantee ends before the start date");
    const invoice = input.invoice_status ?? existing?.invoice_status ?? "not_sent";
    const recruiter = input.recruiter_id !== undefined ? input.recruiter_id || null : existing?.recruiter_id ?? ctx.userId;
    const notes = input.notes !== undefined ? (input.notes ? String(input.notes).slice(0, 5000) : null) : existing?.notes ?? null;

    if (existing) {
        await execute(
            "UPDATE recruit_placements SET start_date = ?, salary = ?, currency = ?, fee_amount = ?, fee_edited = ?, guarantee_end = ?, invoice_status = ?, recruiter_id = ?, notes = ?, client_id = ?, candidate_name = ? WHERE id = ? AND workspace_id = ?",
            [start, salary, currency, fee, edited ? 1 : 0, gEnd, invoice, recruiter, notes, job.client_id ?? null, c.name, existing.id, ctx.workspaceId],
        );
    } else {
        await execute(
            "INSERT INTO recruit_placements (id, workspace_id, candidate_id, job_id, client_id, recruiter_id, candidate_name, start_date, salary, currency, fee_amount, fee_edited, guarantee_end, invoice_status, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [randomUUID(), ctx.workspaceId, candidateId, c.job_id, job.client_id ?? null, recruiter, c.name, start, salary, currency, fee, edited ? 1 : 0, gEnd, invoice, notes, ctx.userId],
        );
    }
    if (viewStage(c.stage, "agency") !== "placed") await patchCandidate(ctx, candidateId, { stage: "placed" }, { mode: "agency" });
    else await touchPeople(ctx, [String(c.profile_key)]);
    await touchClient(ctx, job.client_id);
    return getPlacementOfCandidate(ctx, candidateId);
}

export async function getPlacementOfCandidate(ctx: CrmContext, candidateId: string): Promise<PlacementView | null> {
    const r = await queryOne<any>("SELECT * FROM recruit_placements WHERE candidate_id = ? AND workspace_id = ? LIMIT 1", [candidateId, ctx.workspaceId]);
    return r ? view(r, await namesFor(ctx, [r])) : null;
}

/** Only the invoice status, notes or recruiter (the list's quick edits). */
export async function patchPlacement(ctx: CrmContext, id: string, input: Pick<PlacementInput, "invoice_status" | "notes" | "recruiter_id">) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const row = await queryOne<any>("SELECT candidate_id FROM recruit_placements WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    if (!row) throw notFound("Placement");
    return savePlacement(ctx, String(row.candidate_id), input);
}

/** Deletes the record (the candidate's stage is left as it is: move them yourself if the placement fell through). */
export async function deletePlacement(ctx: CrmContext, id: string) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const res: any = await execute("DELETE FROM recruit_placements WHERE id = ? AND workspace_id = ?", [id, ctx.workspaceId]);
    if (!Number(res?.affectedRows ?? 0)) throw notFound("Placement");
    return { deleted: true };
}

export interface PlacementFilters { from?: string; to?: string; client_id?: string; recruiter_id?: string; invoice_status?: InvoiceStatus }

async function rows(ctx: CrmContext, f: PlacementFilters) {
    const w = ["workspace_id = ?"];
    const p: any[] = [ctx.workspaceId];
    if (f.from) { w.push("start_date >= ?"); p.push(f.from); }
    if (f.to) { w.push("start_date <= ?"); p.push(f.to); }
    if (f.client_id) { w.push("client_id = ?"); p.push(f.client_id); }
    if (f.recruiter_id) { w.push("recruiter_id = ?"); p.push(f.recruiter_id); }
    if (f.invoice_status) { w.push("invoice_status = ?"); p.push(f.invoice_status); }
    return query<any>(`SELECT * FROM recruit_placements WHERE ${w.join(" AND ")} ORDER BY start_date DESC, created_at DESC LIMIT 5000`, p);
}

export async function listPlacements(ctx: CrmContext, f: PlacementFilters = {}): Promise<PlacementView[]> {
    await requireAgency(ctx);
    const r = await rows(ctx, f);
    const n = await namesFor(ctx, r);
    return r.map((x: any) => view(x, n));
}

/** The revenue view: placements and fees per start month, per client, per recruiter, and the totals (each currency on its own). */
export async function placementSummary(ctx: CrmContext, f: PlacementFilters = {}) {
    const list = await listPlacements(ctx, f);
    return summarize(list.map((p) => ({ start_date: p.start_date, client_id: p.client_id, client_name: p.client_name, recruiter_id: p.recruiter_id, currency: p.currency, fee_amount: p.fee_amount, invoice_status: p.invoice_status })));
}

/** Agency facts of one candidate for the side panel: who owns them in the pool, what the client said on each shortlist, and the placement. */
export async function candidateAgencyInfo(ctx: CrmContext, candidateId: string) {
    await requireAgency(ctx);
    const person = await poolPersonOfCandidate(ctx, candidateId);
    // the recruit tables share one collation, so these JOINs stay inside them (never with `leads`)
    const items = await query<any>(
        "SELECT i.shortlist_id, s.title, i.feedback, i.feedback_comment, i.feedback_at, i.name_requested_at, i.name_revealed FROM recruit_shortlist_items i JOIN recruit_shortlists s ON s.id = i.shortlist_id AND s.workspace_id = i.workspace_id WHERE i.workspace_id = ? AND i.candidate_id = ? ORDER BY i.created_at DESC LIMIT 20",
        [ctx.workspaceId, candidateId],
    );
    const job = await queryOne<any>("SELECT j.client_id FROM recruit_candidates c JOIN recruit_jobs j ON j.id = c.job_id AND j.workspace_id = c.workspace_id WHERE c.id = ? AND c.workspace_id = ? LIMIT 1", [candidateId, ctx.workspaceId]);
    return {
        person,
        client_id: job?.client_id ?? null,
        shortlists: items.map((i: any) => ({ shortlist_id: String(i.shortlist_id), title: String(i.title), feedback: i.feedback ?? null, comment: i.feedback_comment ?? null, at: iso(i.feedback_at), name_requested: !!i.name_requested_at && !Number(i.name_revealed) })),
        placement: await getPlacementOfCandidate(ctx, candidateId),
    };
}
