/**
 * One answer to "may we email this address?" across the three suppression lists that exist side by side:
 *
 *   channel_suppressions  (migration 221) per workspace + channel + address: unsubscribes, hard bounces, complaints, mirrored stops, manual entries
 *   contact_suppressions  (migration 44)  the bot's permanent stop list, keyed by LinkedIn provider id and lead id (services/bot/suppression.service.ts)
 *   email_blacklist       (schema dump)   no writer anywhere; read by the inbox send gate. Read here, never backfilled.
 *
 * The cold-email send path (services/email-send-compliance.service.ts) uses findEmailSuppression, which is true if ANY of them has the address
 * (contact_suppressions through every lead that has the address or shares its person, plus the lead the send is for).
 *
 * The inbox gate (services/inbox/email/send.service.ts recipientGate) already reads the other two lists; it adds blockedByChannelSuppressions, which
 * hard bounces, complaints, abuse, stop requests, withdrawals and manual entries always block, while an `unsubscribed` row blocks one-to-one inbox
 * mail only when EMAIL_UNSUBSCRIBE_BLOCKS_INBOX is on (an unsubscribe from cold or marketing mail still allows a person-to-person reply).
 */
import { query, queryOne } from "@plutomis/db";
import { extractEmailAddress, unsubscribeBlocksInbox } from "../lib/email-compliance.js";
import { findActiveSuppression } from "./bot/suppression.service.js";
import { findSuppression, normaliseIdentifier } from "./consent.service.js";
import { leadsForEmails } from "./inbox/email/linking.js";

export type EmailSuppressionHit = { source: "channel_suppressions" | "contact_suppressions" | "email_blacklist"; reason: string };

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

export async function findEmailSuppression(workspaceId: string, address: string, opts: { leadId?: string | null } = {}): Promise<EmailSuppressionHit | null> {
    const addr = extractEmailAddress(address);
    if (!workspaceId || !addr) return null;

    const own = await findSuppression(workspaceId, "email", addr);
    if (own) return { source: "channel_suppressions", reason: own.reason };

    // the bot's list is keyed by lead and provider id: every lead that has this address (or shares its person), plus the lead the caller names
    const leads = (await leadsForEmails(workspaceId, [addr])).map((l) => ({ id: l.id, profile_id: l.profile_id }));
    if (opts.leadId && !leads.some((l) => l.id === opts.leadId)) {
        const lead = (await queryOne(`SELECT id, profile_id FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [opts.leadId, workspaceId])) as { id: string; profile_id: string | null } | null;
        if (lead) leads.push(lead);
    }
    if (leads.length > 0) {
        const leadIds = leads.map((l) => l.id);
        const providers = [...new Set(leads.map((l) => l.profile_id).filter(Boolean))] as string[];
        let hit = await findActiveSuppression(workspaceId, { providerId: providers[0] ?? null, leadIds });
        for (let i = 1; !hit && i < providers.length; i++) hit = await findActiveSuppression(workspaceId, { providerId: providers[i], leadIds: [] });
        if (hit) return { source: "contact_suppressions", reason: hit.reason };
    }

    const bl = (await query(`SELECT email_address FROM email_blacklist WHERE workspace_id = ? AND email_address = ? LIMIT 1`, [workspaceId, addr]).catch(() => [])) as unknown[];
    if (bl.length > 0) return { source: "email_blacklist", reason: "blacklisted" };
    return null;
}

export async function isEmailSuppressed(workspaceId: string, address: string, opts: { leadId?: string | null } = {}): Promise<boolean> {
    return (await findEmailSuppression(workspaceId, address, opts)) !== null;
}

/** The addresses among `emails` that channel_suppressions blocks for one-to-one inbox mail (see the header for the unsubscribe exception). */
export async function blockedByChannelSuppressions(workspaceId: string, emails: string[]): Promise<string[]> {
    // the same normalisation the rows were written with (lowercase, mailto: stripped, shape checked)
    const list = [...new Set(emails.map((e) => normaliseIdentifier("email", e)).filter((e): e is string => !!e))];
    if (!workspaceId || list.length === 0) return [];
    const rows = (await query(
        `SELECT identifier_norm, reason FROM channel_suppressions WHERE workspace_id = ? AND channel = 'email' AND lifted_at IS NULL AND identifier_norm IN (${marks(list.length)})`,
        [workspaceId, ...list],
    )) as { identifier_norm: string; reason: string }[];
    const unsubscribeBlocks = unsubscribeBlocksInbox();
    return rows.filter((r) => r.reason !== "unsubscribed" || unsubscribeBlocks).map((r) => r.identifier_norm);
}
