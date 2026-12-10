/**
 * Who may see a meeting note, and what it may be linked to.
 *
 * A note linked to a lead, person or booking follows that person: a member does not see (or link) notes of a hidden person, an
 * admin sees all. A note that is not linked to anything is private to the person who made it (and admins). Viewers read what they
 * can see and write nothing. Foreign and missing ids are the same 404 everywhere.
 */
import { queryOne } from "@plutomis/db";
import { notFound, invalid } from "./errors.js";
import type { Ctx } from "./devices.service.js";

export const isAdminRole = (role: string) => role === "owner" || role === "admin";

/** SQL condition (alias `a` is meeting_recordings) for the notes `ctx` may see, with its parameters. */
export function visibleSql(ctx: Ctx, a = "r"): { sql: string; params: string[] } {
    if (isAdminRole(ctx.role)) return { sql: "1=1", params: [] };
    const sql = `((${a}.person_id IS NULL AND ${a}.lead_id IS NULL AND ${a}.booking_id IS NULL AND ${a}.created_by = ?) OR
      ((${a}.person_id IS NOT NULL OR ${a}.lead_id IS NOT NULL OR ${a}.booking_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = ${a}.workspace_id AND hp.id = ${a}.person_id AND hp.hidden = 1)
        AND NOT EXISTS (SELECT 1 FROM leads hl JOIN people hp2 ON hp2.workspace_id = hl.workspace_id AND hp2.id = hl.person_id WHERE hl.workspace_id = ${a}.workspace_id AND hl.id = ${a}.lead_id AND hp2.hidden = 1)
        AND NOT EXISTS (SELECT 1 FROM bookings hb JOIN people hp3 ON hp3.workspace_id = hb.workspace_id AND hp3.id = hb.person_id WHERE hb.workspace_id = ${a}.workspace_id AND hb.id = ${a}.booking_id AND hp3.hidden = 1)))`;
    return { sql, params: [ctx.userId] };
}

export type ResolvedLinks = { booking_id: string | null; lead_id: string | null; person_id: string | null };

async function personVisible(ctx: Ctx, personId: string | null): Promise<boolean> {
    if (!personId || isAdminRole(ctx.role)) return true;
    const p = await queryOne<any>(`SELECT hidden FROM people WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, personId]);
    return !!p && !p.hidden;
}

/**
 * Checks that the booking and lead exist in this workspace and that the person behind them is visible to `ctx`, and returns the
 * ids to store (a booking brings its lead and person along). A booking or lead the caller may not see is a plain 404.
 */
export async function resolveLinks(ctx: Ctx, input: { booking_id?: string | null; lead_id?: string | null }): Promise<ResolvedLinks> {
    let bookingId: string | null = null;
    let leadId: string | null = null;
    let personId: string | null = null;
    if (input.booking_id) {
        const b = await queryOne<any>(`SELECT id, lead_id, person_id FROM bookings WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, input.booking_id]);
        if (!b || !(await personVisible(ctx, b.person_id))) throw notFound("Booking");
        bookingId = b.id;
        leadId = b.lead_id ?? null;
        personId = b.person_id ?? null;
    }
    if (input.lead_id) {
        const l = await queryOne<any>(`SELECT id, person_id FROM leads WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, input.lead_id]);
        if (!l || !(await personVisible(ctx, l.person_id))) throw notFound("Lead");
        if (leadId && leadId !== l.id) throw invalid("lead_id", "This lead is not the one on the booking");
        leadId = l.id;
        personId = personId ?? l.person_id ?? null;
    }
    return { booking_id: bookingId, lead_id: leadId, person_id: personId };
}
