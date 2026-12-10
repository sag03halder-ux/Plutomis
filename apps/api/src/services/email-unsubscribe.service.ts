/**
 * One unsubscribe, from the link in an email or from a mail client's one-click button (RFC 8058).
 *
 * The signed token names the workspace, the address and (when known) the mailbox, lead and campaign. Unsubscribing:
 *   1. appends an `unsubscribed` row to the consent ledger and puts the address on the email suppression list (recordConsent),
 *   2. writes the email.unsubscribed activity event,
 *   3. writes an `unsubscribed` email_events row for the mailbox so campaign analytics see it.
 * It is idempotent: the same link clicked twice (or prefetched by a mail scanner and then clicked) leaves one ledger row per day.
 * The send path only acts on the suppression when EMAIL_SUPPRESSION_ENFORCED is on.
 */
import { execute, queryOne } from "@plutomis/db";
import { createHash, randomUUID } from "node:crypto";
import { verifyUnsubscribeToken, type UnsubscribeClaims } from "../lib/email-compliance.js";
import { emitComplianceEvent, normaliseIdentifier, recordConsent } from "./consent.service.js";

export type UnsubscribeVia = "one_click" | "confirm_page";
export type UnsubscribeOutcome = { ok: true; email: string; alreadyUnsubscribed: boolean } | { ok: false; reason: "invalid_token" };

/** j***@example.com: enough for the person to recognise the address on the confirm page, not enough to harvest one from a leaked link. */
export function maskEmail(email: string): string {
    const at = email.lastIndexOf("@");
    if (at < 1) return "***";
    return `${email[0]}***${email.slice(at)}`;
}

export function claimsFromToken(token: unknown): UnsubscribeClaims | null {
    return verifyUnsubscribeToken(token);
}

export async function processUnsubscribe(token: unknown, ctx: { via: UnsubscribeVia; ip?: string | null; userAgent?: string | null; log?: any }): Promise<UnsubscribeOutcome> {
    const claims = verifyUnsubscribeToken(token);
    if (!claims) return { ok: false, reason: "invalid_token" };
    const email = normaliseIdentifier("email", claims.e); // a token that names something that is not an address is not valid, never a 500
    if (!email) return { ok: false, reason: "invalid_token" };
    const day = new Date().toISOString().slice(0, 10);
    const ref = `${createHash("sha256").update(String(token)).digest("hex").slice(0, 24)}:${day}`;
    const already = (await queryOne(`SELECT id FROM channel_suppressions WHERE workspace_id = ? AND channel = 'email' AND identifier_norm = ? AND lifted_at IS NULL LIMIT 1`, [claims.w, email])) as { id: string } | null;

    const res = await recordConsent({
        workspaceId: claims.w, channel: "email", identifier: email, status: "unsubscribed", legalBasis: "unknown",
        source: "unsubscribe_link", sourceRef: ref, leadId: claims.l ?? null, emailAccountId: claims.a ?? null,
        evidence: { via: ctx.via, ip: ctx.ip ?? null, user_agent: ctx.userAgent ? String(ctx.userAgent).slice(0, 300) : null, campaign_id: claims.c ?? null, email_account_id: claims.a ?? null, lead_id: claims.l ?? null },
        actor: { type: "contact", id: `email:${email}` }, skipEvent: true, log: ctx.log,
    });
    if (res.created) {
        await emitComplianceEvent({
            workspaceId: claims.w, action: "email.unsubscribed", actor: { type: "contact", id: `email:${email}` },
            leadId: claims.l ?? null, emailAccountId: claims.a ?? null, emailAddress: email,
            payload: { email, via: ctx.via, campaign_id: claims.c ?? null },
            source: "unsubscribe_link", sourceRef: ref, log: ctx.log,
        });
        if (claims.a) {
            try {
                const acct = (await queryOne(`SELECT id FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1`, [claims.a, claims.w])) as { id: string } | null;
                if (acct) {
                    await execute(
                        `INSERT INTO email_events (id, workspace_id, email_account_id, lead_id, event_type, timestamp, metadata) VALUES (?, ?, ?, ?, 'unsubscribed', ?, ?)`,
                        [randomUUID(), claims.w, claims.a, claims.l ?? null, new Date(), JSON.stringify({ via: ctx.via, campaign_id: claims.c ?? null })],
                    );
                }
            } catch (err: any) {
                ctx.log?.warn?.({ err: err?.message }, "[UNSUBSCRIBE] email_events row failed");
            }
        }
    }
    return { ok: true, email, alreadyUnsubscribed: !!already && !res.created };
}
