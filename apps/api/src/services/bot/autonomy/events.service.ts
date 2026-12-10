/** Append-only log of what the autonomy layer did and why (migration 54, bot_autonomy_events). Never throws: a failed log line must not undo a send. */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";

export type AutonomyEventKind =
    | "auto_sent" | "audit_failed_at_send" | "anomaly_paused" | "assist_paused" | "assist_resumed" | "budget_exhausted" | "sample_marked"
    // Autopilot (B4): every decision, the sends, the caps and holds, the guard rail signals and the switches
    | "autopilot_decision" | "autopilot_sent" | "autopilot_held" | "anomaly_signal" | "send_failed" | "booking_done" | "booking_failed"
    | "account_paused" | "account_resumed" | "account_downgraded" | "account_restored" | "nudge_sent";

export async function recordAutonomyEvent(e: { workspaceId: string; campaignId?: string | null; leadId?: string | null; draftId?: string | null; kind: AutonomyEventKind; detail?: Record<string, unknown> | null }): Promise<void> {
    try {
        await execute(
            `INSERT INTO bot_autonomy_events (id, workspace_id, campaign_id, lead_id, draft_id, kind, detail) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), e.workspaceId, e.campaignId ?? null, e.leadId ?? null, e.draftId ?? null, e.kind, e.detail ? JSON.stringify(e.detail) : null],
        );
    } catch {
        /* the event is a log line */
    }
}

export type AutonomyEventView = { id: string; kind: string; campaign_id: string | null; lead_id: string | null; draft_id: string | null; detail: any; created_at: string };

export async function listAutonomyEvents(workspaceId: string, opts: { campaignId?: string | null; kinds?: string[]; limit?: number } = {}): Promise<AutonomyEventView[]> {
    const where = ["workspace_id = ?"];
    const params: any[] = [workspaceId];
    if (opts.campaignId) { where.push("campaign_id = ?"); params.push(opts.campaignId); }
    if (opts.kinds?.length) { where.push(`kind IN (${opts.kinds.map(() => "?").join(",")})`); params.push(...opts.kinds); }
    const rows = (await query(`SELECT * FROM bot_autonomy_events WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ${Math.min(Math.max(Math.trunc(opts.limit ?? 20), 1), 100)}`, params)) as any[];
    return rows.map((r) => {
        let detail: any = null;
        try { detail = r.detail ? JSON.parse(r.detail) : null; } catch { detail = null; }
        return { id: r.id, kind: r.kind, campaign_id: r.campaign_id ?? null, lead_id: r.lead_id ?? null, draft_id: r.draft_id ?? null, detail, created_at: new Date(r.created_at).toISOString() };
    });
}
