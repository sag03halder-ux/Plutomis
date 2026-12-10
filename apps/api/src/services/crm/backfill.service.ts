/**
 * People backfill (migration 39): creates people and companies from existing leads and sets leads.person_id.
 *
 * Properties the research asked for:
 *  - batched: leads are read in id order, `batch_size` at a time, never the whole table;
 *  - resumable and idempotent: only leads with person_id IS NULL are read, and the last lead id handled is stored on
 *    crm_backfill_runs, so a stopped run continues where it stopped and a finished run changes nothing when repeated;
 *  - dry run first: a dry run writes no CRM data. It walks the same leads and reports how many people and companies a
 *    real run would create, how many duplicates (the same person in several sheets) collapse, and which identifiers
 *    point at several people. Only crm_backfill_runs (progress and the report) is written;
 *  - behaviour unchanged if absent: nothing here touches a lead except setting person_id.
 * Every query is scoped to one workspace.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { companyKeyFromLead, identifiersFromLead } from "../../lib/crm-identifiers.js";
import { ensurePersonForLead, findCompanyIdentifiers, findPersonIdentifiers, type LeadRow } from "./identity.service.js";

export const CRM_BACKFILL_JOB = "crm:backfill-people";
export const DEFAULT_BATCH_SIZE = 200;
const STALE_RUN_MINUTES = 15;

export type BackfillStats = {
    leads_scanned: number;
    leads_without_identifiers: number;
    people_created: number;
    leads_attached_to_existing_person: number;
    duplicate_leads: number;
    companies_created: number;
    leads_with_company: number;
    identifier_conflicts: number;
    errors: number;
    sample_duplicates: { person: string; lead_ids: string[] }[];
};

export const emptyStats = (): BackfillStats => ({
    leads_scanned: 0,
    leads_without_identifiers: 0,
    people_created: 0,
    leads_attached_to_existing_person: 0,
    duplicate_leads: 0,
    companies_created: 0,
    leads_with_company: 0,
    identifier_conflicts: 0,
    errors: 0,
    sample_duplicates: [],
});

type Logger = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void } | undefined;

export type BackfillRun = {
    id: string;
    workspace_id: string;
    dry_run: boolean;
    status: "queued" | "running" | "completed" | "failed";
    cursor_lead_id: string;
    stats: BackfillStats;
    error: string | null;
    started_at: string;
    updated_at: string;
    finished_at: string | null;
};

function toRun(r: any): BackfillRun {
    let stats = emptyStats();
    try {
        if (r.stats_json) stats = { ...emptyStats(), ...JSON.parse(r.stats_json) };
    } catch {
        /* keep empty */
    }
    return {
        id: r.id,
        workspace_id: r.workspace_id,
        dry_run: !!r.dry_run,
        status: r.status,
        cursor_lead_id: r.cursor_lead_id,
        stats,
        error: r.error ?? null,
        started_at: r.started_at instanceof Date ? r.started_at.toISOString() : r.started_at,
        updated_at: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
        finished_at: r.finished_at ? (r.finished_at instanceof Date ? r.finished_at.toISOString() : r.finished_at) : null,
    };
}

export async function getRun(workspaceId: string, runId: string): Promise<BackfillRun | null> {
    const row = await queryOne(`SELECT * FROM crm_backfill_runs WHERE id = ? AND workspace_id = ? LIMIT 1`, [runId, workspaceId]);
    return row ? toRun(row) : null;
}

export class BackfillBusyError extends Error {
    constructor(public runId: string) {
        super("A backfill is already running for this workspace");
        this.name = "BackfillBusyError";
    }
}

/** Creates a queued run. Refuses while another run for the workspace was active in the last 15 minutes. */
export async function createRun(workspaceId: string, opts: { dry_run: boolean; requested_by?: string | null; resume_run_id?: string | null }): Promise<BackfillRun> {
    const active = (await queryOne(
        `SELECT id FROM crm_backfill_runs WHERE workspace_id = ? AND status IN ('queued','running') AND id <> ? AND updated_at > NOW(3) - INTERVAL ${STALE_RUN_MINUTES} MINUTE ORDER BY started_at DESC LIMIT 1`,
        [workspaceId, opts.resume_run_id ?? ""],
    )) as { id: string } | null;
    if (active) throw new BackfillBusyError(active.id);
    if (opts.resume_run_id) {
        const prev = await getRun(workspaceId, opts.resume_run_id);
        if (!prev) throw new Error("run_not_found");
        if (prev.status === "completed") return prev; // nothing to resume
        await execute(`UPDATE crm_backfill_runs SET status = 'queued', error = NULL WHERE id = ? AND workspace_id = ?`, [prev.id, workspaceId]);
        return { ...prev, status: "queued" };
    }
    const id = randomUUID();
    await execute(
        `INSERT INTO crm_backfill_runs (id, workspace_id, dry_run, status, stats_json, requested_by) VALUES (?, ?, ?, 'queued', ?, ?)`,
        [id, workspaceId, opts.dry_run ? 1 : 0, JSON.stringify(emptyStats()), opts.requested_by ?? null],
    );
    return (await getRun(workspaceId, id))!;
}

export const LEAD_COLUMNS = `id, workspace_id, profile_id, member_urn, profile_url, name, first_name, last_name, headline, occupation, location,
  profile_picture_url, current_company, email, contact_emails, company_id, company_website, primary_domain, primary_domain_source,
  sent_date, accepted_date, response_date, last_follow_up_date, inmail_sent_date, last_engagement_at, profile_viewed_date`;

/** In-memory picture of "what a real run would have created so far", so a dry run reports duplicates truthfully. */
class DryRunState {
    persons = new Map<string, string>(); // "kind|value" -> person key (real id or virtual)
    leadsByPerson = new Map<string, string[]>();
    companies = new Map<string, string>();
    virtual = 0;
}

async function dryRunBatch(workspaceId: string, leads: LeadRow[], stats: BackfillStats, state: DryRunState): Promise<void> {
    const leadIds = leads.map((l) => identifiersFromLead(l));
    const existing = await findPersonIdentifiers(workspaceId, leadIds.flat());
    for (const r of existing) if (!state.persons.has(`${r.kind}|${r.value_norm}`)) state.persons.set(`${r.kind}|${r.value_norm}`, r.person_id);
    const keys = leads.map((l) => companyKeyFromLead(l));
    const companyRows = await findCompanyIdentifiers(workspaceId, keys.flatMap((k) => (k ? (k.name_only ? k.identifiers : k.identifiers.filter((i) => i.kind !== "name_alt")) : [])));
    for (const r of companyRows) if (!state.companies.has(`${r.kind}|${r.value_norm}`)) state.companies.set(`${r.kind}|${r.value_norm}`, r.company_id);

    leads.forEach((lead, i) => {
        stats.leads_scanned++;
        const ids = leadIds[i]!;
        if (ids.length === 0) {
            stats.leads_without_identifiers++;
            return;
        }
        const key = keys[i];
        if (key) {
            stats.leads_with_company++;
            const lookup = key.name_only ? key.identifiers : key.identifiers.filter((k) => k.kind !== "name_alt");
            if (!lookup.some((k) => state.companies.has(`${k.kind}|${k.value_norm}`))) {
                stats.companies_created++;
                state.virtual++;
                for (const k of key.identifiers) if (!state.companies.has(`${k.kind}|${k.value_norm}`)) state.companies.set(`${k.kind}|${k.value_norm}`, `virtual-${state.virtual}`);
            }
        }
        const owners = [...new Set(ids.map((id) => state.persons.get(`${id.kind}|${id.value_norm}`)).filter((v): v is string => !!v))];
        let person: string;
        if (owners.length === 0) {
            state.virtual++;
            person = `virtual-${state.virtual}`;
            stats.people_created++;
        } else {
            person = owners[0]!;
            if (owners.length > 1) stats.identifier_conflicts++;
            if (person.startsWith("virtual-")) stats.duplicate_leads++;
            else stats.leads_attached_to_existing_person++;
        }
        for (const id of ids) if (!state.persons.has(`${id.kind}|${id.value_norm}`)) state.persons.set(`${id.kind}|${id.value_norm}`, person);
        const group = state.leadsByPerson.get(person) ?? [];
        group.push(lead.id);
        state.leadsByPerson.set(person, group);
        if (group.length === 2 && stats.sample_duplicates.length < 10) stats.sample_duplicates.push({ person: lead.name ?? person, lead_ids: group });
    });
}

async function realBatch(workspaceId: string, leads: LeadRow[], stats: BackfillStats, log: Logger): Promise<void> {
    for (const lead of leads) {
        stats.leads_scanned++;
        try {
            const res = await ensurePersonForLead(workspaceId, lead);
            if (res.status === "no_identifiers") {
                stats.leads_without_identifiers++;
                continue;
            }
            if (res.created) stats.people_created++;
            else {
                stats.leads_attached_to_existing_person++;
                stats.duplicate_leads++;
            }
            if (res.company_id) stats.leads_with_company++;
            if (res.company_created) stats.companies_created++;
            if (res.conflict_person_ids.length > 0) stats.identifier_conflicts++;
        } catch (err: any) {
            stats.errors++;
            log?.error?.({ lead_id: lead.id, err: err?.message }, "[CRM_BACKFILL] lead failed");
        }
    }
}

/**
 * Runs (or continues) one backfill run to the end or until `maxBatches`. Returns the run as stored.
 * `dry_run` is read from the run row, never from the caller, so a queued job cannot be flipped to a real run.
 */
export async function runBackfill(workspaceId: string, runId: string, opts: { batchSize?: number; maxBatches?: number; log?: Logger } = {}): Promise<BackfillRun> {
    const run = await getRun(workspaceId, runId);
    if (!run) throw new Error("run_not_found");
    if (run.status === "completed") return run;
    const batchSize = Math.min(Math.max(opts.batchSize ?? DEFAULT_BATCH_SIZE, 1), 1000);
    const stats = run.stats;
    let cursor = run.cursor_lead_id;
    const state = new DryRunState();
    await execute(`UPDATE crm_backfill_runs SET status = 'running', error = NULL WHERE id = ? AND workspace_id = ?`, [runId, workspaceId]);
    try {
        let batches = 0;
        for (;;) {
            if (opts.maxBatches !== undefined && batches >= opts.maxBatches) break;
            const leads = (await query(
                `SELECT ${LEAD_COLUMNS} FROM leads WHERE workspace_id = ? AND person_id IS NULL AND id > ? ORDER BY id LIMIT ?`,
                [workspaceId, cursor, batchSize],
            )) as LeadRow[];
            if (leads.length === 0) {
                await execute(
                    `UPDATE crm_backfill_runs SET status = 'completed', stats_json = ?, cursor_lead_id = ?, finished_at = ? WHERE id = ? AND workspace_id = ?`,
                    [JSON.stringify(stats), cursor, new Date(), runId, workspaceId],
                );
                return (await getRun(workspaceId, runId))!;
            }
            if (run.dry_run) await dryRunBatch(workspaceId, leads, stats, state);
            else await realBatch(workspaceId, leads, stats, opts.log);
            cursor = leads[leads.length - 1]!.id;
            batches++;
            await execute(`UPDATE crm_backfill_runs SET stats_json = ?, cursor_lead_id = ? WHERE id = ? AND workspace_id = ?`, [JSON.stringify(stats), cursor, runId, workspaceId]);
        }
        // stopped by maxBatches: leave it resumable
        await execute(`UPDATE crm_backfill_runs SET status = 'queued' WHERE id = ? AND workspace_id = ?`, [runId, workspaceId]);
    } catch (err: any) {
        await execute(`UPDATE crm_backfill_runs SET status = 'failed', error = ? WHERE id = ? AND workspace_id = ?`, [String(err?.message ?? err).slice(0, 1000), runId, workspaceId]);
        throw err;
    }
    return (await getRun(workspaceId, runId))!;
}

/** The BullMQ job body: `data` is trusted only for the ids; the workspace is re-checked against the run row. */
export async function runCrmBackfillJob(data: { run_id?: string; workspace_id?: string }, log?: Logger) {
    if (!data?.run_id || !data?.workspace_id) throw new Error("crm:backfill-people needs run_id and workspace_id");
    const run = await runBackfill(data.workspace_id, data.run_id, { log });
    log?.info?.({ run_id: run.id, status: run.status, stats: run.stats }, "[CRM_BACKFILL] finished");
    return { success: run.status === "completed", run_id: run.id, status: run.status };
}

export async function backfillReport(workspaceId: string) {
    const [leads, linked, people, companies, runs] = await Promise.all([
        queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ?`, [workspaceId]),
        queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND person_id IS NOT NULL`, [workspaceId]),
        queryOne(`SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND merged_into IS NULL`, [workspaceId]),
        queryOne(`SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ?`, [workspaceId]),
        query(`SELECT * FROM crm_backfill_runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT 5`, [workspaceId]),
    ]);
    const total = Number((leads as any)?.n ?? 0);
    const done = Number((linked as any)?.n ?? 0);
    return {
        leads_total: total,
        leads_linked: done,
        leads_remaining: Math.max(total - done, 0),
        people: Number((people as any)?.n ?? 0),
        companies: Number((companies as any)?.n ?? 0),
        runs: (runs as any[]).map(toRun),
    };
}
