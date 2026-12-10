/**
 * Plutomis Community: there are no suite plans or trials, so no workspace holds a suite by plan and writes are never
 * refused as read only. A suite is open only by its env flag (see services/suite-access/grants.ts).
 */
import type { PaidSuite } from "../../lib/suite-plans.js";

export async function refreshSuiteGrants(_log?: any): Promise<boolean> {
    return true;
}
export async function ensureFreshGrants(_maxAgeMs = 5_000, _log?: any): Promise<void> {}
export function startSuiteGrantRefresher(_log?: any): { stop: () => void } {
    return { stop: () => {} };
}
export function suiteHeldByPlan(_suite: PaidSuite, _workspaceId: string | null | undefined, _env?: Record<string, string | undefined>, _now?: number): boolean {
    return false;
}
export function suiteIsReadOnly(_suite: PaidSuite, _workspaceId: string | null | undefined, _flagOpen: boolean): boolean {
    return false;
}
export function suiteWriteRefusal(_suite: PaidSuite, _workspaceId: string | null | undefined, _method: string, _env?: Record<string, string | undefined>, _now?: number): null {
    return null;
}
export function scopeHoldsSuite(_scopeType: string, _scopeId: string): boolean {
    return false;
}
