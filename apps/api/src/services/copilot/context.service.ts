/**
 * The page context Pluto is given (migration 69): which screen the person is on and which record is open, as structured fields.
 * The browser sends { page, entity_type, entity_id }; this verifies the record exists IN THE WORKSPACE and returns its name and status, so the prompt
 * never carries text the browser could have made up, and a foreign or missing id simply drops out (the same as no context). Never raw page text.
 */
import { sanitizePageContext, type PageContext } from "../../lib/copilot.js";
import type { Db } from "../business-profile/profile.service.js";

const LOOKUP: Record<string, { table: string; label: string; status?: string }> = {
    campaign: { table: "campaigns", label: "name", status: "status" },
    lead_sheet: { table: "lead_sheets", label: "name" },
    lead: { table: "leads", label: "name", status: "status" },
    person: { table: "people", label: "full_name" },
    company: { table: "companies", label: "name" },
    deal: { table: "deals", label: "title", status: "status" },
    task: { table: "tasks", label: "title", status: "status" },
    doc: { table: "docs", label: "title" },
    booking: { table: "bookings", label: "attendee_name", status: "status" },
};

export type VerifiedContext = { context: PageContext | null; record: { label: string | null; status: string | null } | null };

export async function verifyPageContext(db: Db, workspaceId: string, raw: unknown): Promise<VerifiedContext> {
    const context = sanitizePageContext(raw);
    if (!context) return { context: null, record: null };
    if (!context.entity_type || !context.entity_id) return { context, record: null };
    const spec = LOOKUP[context.entity_type];
    if (!spec) return { context: { page: context.page }, record: null }; // no lookup for this type: the id cannot be verified, so it is not passed on
    try {
        const row = (await db.queryOne(`SELECT ${spec.label} AS label${spec.status ? `, ${spec.status} AS status` : ""} FROM ${spec.table} WHERE id = ? AND workspace_id = ? LIMIT 1`, [context.entity_id, workspaceId])) as any;
        if (!row) return { context: { page: context.page }, record: null };
        return { context, record: { label: row.label == null ? null : String(row.label), status: row.status == null ? null : String(row.status) } };
    } catch {
        return { context: { page: context.page }, record: null };
    }
}
