/**
 * Which of the bot and booking stages (phase F3) a workspace can show, decided by whether their source exists in THAT
 * workspace. A stage with no source is listed as "Not tracked yet" with the reason, never as zero.
 *
 *   qualified        a reply was marked qualified (a person's mark, or the AI bot's qualified_book and qualified_handoff events,
 *                    see reconcile.service.ts), so at least one `qualified` event exists
 *   meeting_booked   the workspace has a meeting type or a booking (the booking core of migration 46 is in use)
 *   meeting_held     with meeting_booked (a held meeting is a booked one)
 *   deal_won         the workspace has CRM deals
 *
 * The answer is cached per workspace for a short while so the funnel counts and the Outreach drill-down (which both ask)
 * agree within a request and cost almost nothing. Any database error (for example a table that does not exist yet) means
 * "not available", never a failed funnel.
 */
import { query } from "@plutomis/db";
import { EXT_STAGES, normalizeExt, type ExtKey } from "./stages.js";

export type Availability = { tracked: ExtKey[]; reasons: Partial<Record<ExtKey, string>> };

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: Availability }>();
/** For tests that change the data and ask again. */
export const clearAvailabilityCache = () => cache.clear();

async function exists(sql: string, workspaceId: string): Promise<boolean> {
    try {
        const rows = (await query(sql, [workspaceId])) as any[];
        return rows.length > 0;
    } catch {
        return false;
    }
}

export async function getAvailability(workspaceId: string, now = Date.now()): Promise<Availability> {
    const hit = cache.get(workspaceId);
    if (hit && now - hit.at < TTL_MS) return hit.value;
    const [qualified, meetingType, booking, deals] = await Promise.all([
        exists("SELECT 1 FROM lead_stage_events WHERE workspace_id = ? AND stage = 'qualified' LIMIT 1", workspaceId),
        exists("SELECT 1 FROM meeting_types WHERE workspace_id = ? AND deleted_at IS NULL LIMIT 1", workspaceId),
        exists("SELECT 1 FROM bookings WHERE workspace_id = ? AND lead_id IS NOT NULL LIMIT 1", workspaceId),
        exists("SELECT 1 FROM deals WHERE workspace_id = ? LIMIT 1", workspaceId),
    ]);
    const tracked: ExtKey[] = [];
    if (qualified) tracked.push("qualified");
    if (meetingType || booking) tracked.push("meeting_booked", "meeting_held");
    if (deals) tracked.push("deal_won");
    const norm = normalizeExt(tracked);
    const reasons: Availability["reasons"] = {};
    for (const e of EXT_STAGES) if (!norm.includes(e.key)) reasons[e.key] = e.reason;
    const value = { tracked: norm, reasons };
    cache.set(workspaceId, { at: now, value });
    return value;
}
