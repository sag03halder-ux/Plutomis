/**
 * "Ignored" leads: the user told us to leave this lead alone.
 *
 * An ignored lead has status = 'ignored' AND process_step = 'ignored', and remembers where it was
 * (ignored_previous_status / ignored_previous_step) so "stop ignoring" can put it back.
 *
 * Most automation picks leads with an allow-list on (status, process_step), so such a lead is simply never selected.
 * The places that do NOT work that way (a deny-list query, a webhook that writes status without looking, a job that
 * was queued a moment before the lead was ignored) check `isIgnoredLead` / `LEAD_IGNORED` explicitly.
 */
export const LEAD_IGNORED = "ignored";

export function isIgnoredLead(lead: { status?: unknown } | null | undefined): boolean {
    return String(lead?.status ?? "") === LEAD_IGNORED;
}

/** The result an action service returns when it declines to touch an ignored lead. */
export function ignoredLeadSkip(lead_id: string) {
    return { success: false, skipped: true, skip_reason: "lead_ignored", error: "Lead is ignored: nothing was done", lead_id };
}
