/**
 * Agency mode (migration 121): a per-workspace setting inside Recruit ("This workspace is a recruitment agency"). Off unless an owner or admin turns it
 * on, and only reachable with RECRUITER_SUITE on for the workspace. Off = no row, or agency_mode 0: Recruit then behaves exactly as in #233.
 *
 * The lookup never fails a Recruit request: a missing table (code deployed before migration 121) reads as off.
 */
import { execute, queryOne } from "@plutomis/db";
import { requireAdmin, type CrmContext } from "../crm/common.js";
import { recruitSuiteEnabled } from "./flag.js";
import type { Mode } from "./agency-stages.js";

const missingTable = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;

/** True when the workspace is in agency mode (the Recruit flag is checked too: off means not an agency, whatever is stored). */
export async function agencyModeOn(workspaceId: string | null | undefined): Promise<boolean> {
    if (!workspaceId || !recruitSuiteEnabled(workspaceId)) return false;
    try {
        const row = await queryOne<any>("SELECT agency_mode FROM recruit_settings WHERE workspace_id = ? LIMIT 1", [workspaceId]);
        return !!Number(row?.agency_mode ?? 0);
    } catch (err) {
        if (missingTable(err)) return false;
        throw err;
    }
}

export const modeOf = async (ctx: Pick<CrmContext, "workspaceId">): Promise<Mode> => ((await agencyModeOn(ctx.workspaceId)) ? "agency" : "in_house");

export interface RecruitSettings { agency_mode: boolean; can_change: boolean; updated_at: string | null }

export async function getSettings(ctx: CrmContext): Promise<RecruitSettings> {
    const row = await queryOne<any>("SELECT agency_mode, updated_at FROM recruit_settings WHERE workspace_id = ? LIMIT 1", [ctx.workspaceId]).catch((err) => {
        if (missingTable(err)) return null;
        throw err;
    });
    return {
        agency_mode: !!Number(row?.agency_mode ?? 0),
        can_change: ctx.role === "owner" || ctx.role === "admin",
        updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
}

/**
 * Owners and admins only. Turning it on fills the talent pool from the candidates already in jobs (each person once, owned by whoever added them first).
 * Turning it off keeps every client, shortlist, placement and the pool: nothing is deleted, and turning it on again shows them as they were.
 */
export async function setAgencyMode(ctx: CrmContext, on: boolean, deps: { syncPool?: (ctx: CrmContext) => Promise<number> } = {}): Promise<RecruitSettings & { pool_added?: number }> {
    requireAdmin(ctx);
    await execute(
        "INSERT INTO recruit_settings (workspace_id, agency_mode, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE agency_mode = VALUES(agency_mode), updated_by = VALUES(updated_by)",
        [ctx.workspaceId, on ? 1 : 0, ctx.userId],
    );
    const pool_added = on && deps.syncPool ? await deps.syncPool(ctx) : undefined;
    return { ...(await getSettings(ctx)), ...(pool_added !== undefined ? { pool_added } : {}) };
}
