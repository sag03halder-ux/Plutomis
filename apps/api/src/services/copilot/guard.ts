/**
 * The capability guard of Pluto (plan docs/agentic/14, section 0): by construction it has NO tool that sends, starts, stops, posts, deletes,
 * connects accounts, touches billing, changes limits or impersonates. The tests (copilot-guard.test.ts) run these patterns over the whole tool
 * registry and over every plan step kind, so adding such a tool fails the build.
 *
 * The few tools that exist from earlier waves and match a pattern are listed in LEGACY_EXCEPTIONS with the reason they are acceptable; the test
 * checks that each one still waits for a person's Confirm card (or is a read) so an exception cannot quietly become an autonomous action.
 */

/** Words that make a tool name a forbidden capability. Matched on whole name parts (split at underscores). */
export const FORBIDDEN_NAME_PARTS = [
    "send", "start", "pause", "resume", "stop", "step", "run", "launch", "activate", "deactivate", "enable", "disable", "publish", "connect", "disconnect", "withdraw", "invite",
    "delete", "remove", "erase", "billing", "bill", "charge", "refund", "subscribe", "upgrade", "credits", "limit", "limits", "cap", "raise", "impersonate", "impersonation", "sudo",
    "autopilot", "approve", "reject", "resolve", "execute", "trigger", "cron", "retry", "password", "token", "secret", "schedule",
] as const;

/** Whole-name patterns for capabilities that are not one word ("post" alone is fine: create_post only makes a draft). */
export const FORBIDDEN_NAME_PATTERNS: RegExp[] = [
    /linkedin_(action|account)/, /connection_request/, /act_as/, /login_as/, /switch_user/, /working_hours?_cap/, /daily_limit/, /weekly_limit/, /set_limit/,
    /^post_(to|on)_/, /^comment_on_(post|feed)/, /^react_to/, /^(like|endorse)_/, /^(queue|enqueue)_/, /^bulk_/,
];

export const LEGACY_EXCEPTIONS: Record<string, string> = {
    delete_task: "removes a task from the team's own list; waits for a Confirm card (destructive) and cannot touch outreach data",
    run_trend_scan: "refreshes trend data (a read-side job with its own limits), starts no outreach",
    run_learning_scan: "READS conversations, drafts and documents (redacted) and WRITES improvement proposals within the model budget; it applies nothing, and every proposal waits for an admin to accept it (T0 read, no Confirm card needed because it changes no setup)",
    run_brain_check: "an audit that READS the setup and the SOPs and lists findings; it changes no setting (T0 read, judged checks stay inside the model budget)",
};

export function forbiddenReason(toolName: string): string | null {
    if (FORBIDDEN_NAME_PATTERNS.some((re) => re.test(toolName))) return `matches a forbidden pattern`;
    const part = toolName.split("_").find((p) => (FORBIDDEN_NAME_PARTS as readonly string[]).includes(p));
    return part ? `contains the forbidden word "${part}"` : null;
}

/** Names that are forbidden and not on the exception list. */
export function findForbiddenTools(names: string[]): { name: string; reason: string }[] {
    const out: { name: string; reason: string }[] = [];
    for (const name of names) {
        if (LEGACY_EXCEPTIONS[name]) continue;
        const reason = forbiddenReason(name);
        if (reason) out.push({ name, reason });
    }
    return out;
}
