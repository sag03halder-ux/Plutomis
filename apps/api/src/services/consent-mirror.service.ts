/**
 * Keeps the consent ledger (consent_records + channel_suppressions) in step with the bot's permanent stop list (contact_suppressions), behind
 * EMAIL_CONSENT_LEDGER (default off). Two calls, both best effort (the caller wraps them; the bot's own write is already stored):
 *
 *   mirrorStopToLedger     a stop, abuse or complaint detected on an inbound message (services/bot/stop-handling.service.ts applyContactStop)
 *                          writes a `withdrawn` ledger row and an email suppression for the e-mail address of each affected lead.
 *   mirrorReleaseToLedger  an admin release of the bot's suppression (services/bot/suppression.service.ts liftSuppression) lifts the mirrored
 *                          suppressions again and appends a `granted` row marked as an admin release, so the two lists never disagree.
 *
 * Only addresses the leads actually have are touched; a lead without an e-mail address is skipped (the contact_suppressions row still stops it).
 */
import { createHash } from "node:crypto";
import { query } from "@plutomis/db";
import { consentLedgerMirrorEnabled } from "../lib/email-compliance.js";
import { adminLift, normaliseIdentifier, recordConsent, type SuppressionReason } from "./consent.service.js";

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

async function emailsOfLeads(workspaceId: string, leadIds: string[]): Promise<{ leadId: string; email: string }[]> {
    const ids = [...new Set(leadIds.filter(Boolean))];
    if (ids.length === 0) return [];
    const rows = (await query(`SELECT id, email FROM leads WHERE workspace_id = ? AND id IN (${marks(ids.length)}) AND email IS NOT NULL AND email <> ''`, [workspaceId, ...ids])) as { id: string; email: string }[];
    const seen = new Set<string>();
    const out: { leadId: string; email: string }[] = [];
    for (const r of rows) {
        const email = normaliseIdentifier("email", r.email);
        if (!email || seen.has(email)) continue;
        seen.add(email);
        out.push({ leadId: r.id, email });
    }
    return out;
}

const shortHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

export async function mirrorStopToLedger(input: {
    workspaceId: string; leadIds: string[]; reason: "stop_request" | "abuse" | "complaint";
    messageId?: string | null; ruleId?: string | null; language?: string | null; log?: any;
}): Promise<number> {
    if (!consentLedgerMirrorEnabled()) return 0;
    let written = 0;
    for (const { leadId, email } of await emailsOfLeads(input.workspaceId, input.leadIds)) {
        const r = await recordConsent({
            workspaceId: input.workspaceId, channel: "email", identifier: email, status: "withdrawn", legalBasis: "unknown",
            source: "stop_detector",
            // one row per message and address: a re-run of the same inbound message never writes a second one
            // hashed whole: a Message-ID can be long, and recordConsent refuses a source_ref over 191 characters
            sourceRef: input.messageId ? `stop:${shortHash(`${input.messageId}|${email}`)}` : undefined,
            leadId, suppressionReason: input.reason,
            evidence: { reason: input.reason, rule_id: input.ruleId ?? null, language: input.language ?? null, message_id: input.messageId ?? null },
            actor: { type: "contact" }, log: input.log,
        });
        if (r.created) written++;
    }
    return written;
}

export async function mirrorReleaseToLedger(input: { workspaceId: string; leadIds: string[]; userId: string; note?: string | null; log?: any }): Promise<number> {
    if (!consentLedgerMirrorEnabled()) return 0;
    const allowed: SuppressionReason[] = ["stop_request", "abuse", "complaint", "manual"];
    let lifted = 0;
    for (const { leadId, email } of await emailsOfLeads(input.workspaceId, input.leadIds)) {
        const r = await adminLift({
            workspaceId: input.workspaceId, channel: "email", identifier: email, userId: input.userId,
            note: input.note?.trim() || "released with the bot suppression", source: "bot_release", allowedReasons: allowed, leadId, log: input.log,
        });
        if (r.status === "lifted") lifted++;
    }
    return lifted;
}
