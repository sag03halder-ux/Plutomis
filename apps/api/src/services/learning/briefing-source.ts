/**
 * Adds the learning loop to the proactive Pluto's briefing through its documented extension point (registerBriefingSource in services/proactive/briefing.service.ts),
 * without touching the proactive code: when improvement proposals wait for a decision, an admin or owner's daily briefing gets one item with the count and a link to the
 * Learning tab. The briefing only ever points at the proposals; accepting one stays a person's click.
 */
import { registerBriefingSource } from "../proactive/briefing.service.js";
import { isAdmin } from "./common.js";
import { openProposalCount } from "./proposals.service.js";

let registered = false;
export function registerLearningBriefingSource(): void {
    if (registered) return;
    registered = true;
    registerBriefingSource(async (_db, ctx) => {
        if (!isAdmin({ role: ctx.role })) return [];
        const { n } = await openProposalCount(ctx.workspaceId);
        if (n === 0) return [];
        return [{
            key: "learning:proposals", kind: "other_attention", severity: "info",
            title: `${n.toLocaleString("en-US")} suggested ${n === 1 ? "improvement waits" : "improvements wait"} for you`,
            detail: "Based on what keeps coming up in conversations and meetings. Nothing changes until you accept it.",
            href: "/settings?tab=business-profile&view=learning", evidence: { label: "Waiting", value: n },
        }];
    });
}
registerLearningBriefingSource();
