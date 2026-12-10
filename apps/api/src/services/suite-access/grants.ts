/**
 * Plutomis Community: there are no admin grants. A suite (Funding, Recruit, Career) is open only when its env flag
 * (FUNDING_SUITE, RECRUITER_SUITE, CAREERS_SUITE) turns it on, for all workspaces ("on") or a list of workspace ids.
 */
import { suiteOpenByFlag, type PaidSuite } from "../../lib/suite-plans.js";

export async function refreshSuiteAccessGrants(_log?: any): Promise<boolean> {
    return true;
}
export async function ensureFreshSuiteAccess(_maxAgeMs = 5_000, _log?: any): Promise<void> {}
export function startSuiteAccessRefresher(_log?: any): { stop: () => void } {
    return { stop: () => {} };
}
export function suiteGrantedByAdmin(_suite: PaidSuite, _workspaceId: string | null | undefined): boolean {
    return false;
}
export function adminGrantedWorkspaces(_suite: PaidSuite): string[] {
    return [];
}
export function suiteOpenByOverride(suite: PaidSuite, workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    return suiteOpenByFlag(suite, workspaceId, env);
}
