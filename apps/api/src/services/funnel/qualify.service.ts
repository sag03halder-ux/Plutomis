/**
 * A person marks a lead's reply as qualified. It writes one `qualified` event (exact, source human, with an optional note) and an
 * activity entry; the funnel starts showing the Qualified stage in the workspace from then on. The mark is part of an append-only
 * log, so it cannot be taken back: there is no "unqualify" (a counter-event would rewrite the history). The lead modal and the review
 * queue show the history of marks instead (qualifiedHistory). Repeating the mark changes nothing (the idempotency key is per lead
 * and quality, the first mark and its note win). The AI bot's qualified_book and qualified_handoff transitions write the same event
 * (reconcile.service.ts), and the first writer wins.
 */
import { query, queryOne } from "@plutomis/db";
import { iso, isAdmin, logCrmActivity, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { clearAvailabilityCache } from "./availability.js";
import { recordLeadStage } from "./stage-events.js";

async function visibleLead(ctx: CrmContext, leadId: string) {
    // foreign, missing and (for members) hidden people's leads all answer the same 404
    const lead = (await queryOne(
        `SELECT l.id, p.hidden FROM leads l LEFT JOIN people p ON p.id = l.person_id AND p.workspace_id = l.workspace_id WHERE l.id = ? AND l.workspace_id = ?`,
        [leadId, ctx.workspaceId],
    )) as { id: string; hidden: number | null } | null;
    if (!lead || (!isAdmin(ctx) && lead.hidden)) throw notFound("Lead");
    return lead;
}

export async function markQualified(ctx: CrmContext, leadId: string, note?: string): Promise<{ lead_id: string; qualified: true; newly_marked: boolean }> {
    requireWrite(ctx);
    await visibleLead(ctx, leadId);
    const text = note?.trim() ? note.trim().slice(0, 500) : null;
    const newly = await recordLeadStage({
        leadId, stage: "qualified", quality: "exact", source: "human", actorType: "human", actorId: ctx.userId, ...(text ? { payload: { note: text } } : {}),
    });
    clearAvailabilityCache();
    if (newly) await logCrmActivity(ctx, { type: "lead", id: leadId }, "status_changed", { funnel_stage: "qualified", ...(text ? { note: text } : {}) });
    return { lead_id: leadId, qualified: true, newly_marked: newly };
}

export type QualifiedMark = { at: string | null; by: "human" | "bot" | "system" | "contact"; actor_id: string | null; source: string; note: string | null };

/** Every qualified event of a lead, oldest first, for the history shown next to the "Mark as qualified" action. */
export async function qualifiedHistory(ctx: CrmContext, leadId: string): Promise<{ lead_id: string; marks: QualifiedMark[] }> {
    await visibleLead(ctx, leadId);
    const rows = (await query(
        `SELECT occurred_at, actor_type, actor_id, source, payload_json FROM lead_stage_events WHERE workspace_id = ? AND lead_id = ? AND stage = 'qualified' ORDER BY occurred_at, id LIMIT 50`,
        [ctx.workspaceId, leadId],
    )) as any[];
    return {
        lead_id: leadId,
        marks: rows.map((r) => {
            let note: string | null = null;
            try { const p = r.payload_json ? JSON.parse(r.payload_json) : null; if (p && typeof p.note === "string") note = p.note; } catch { /* no note */ }
            return { at: iso(r.occurred_at), by: r.actor_type, actor_id: r.actor_id ?? null, source: r.source, note };
        }),
    };
}
