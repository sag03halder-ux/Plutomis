/**
 * "Send this note": ONE connection note to ONE person the finder showed, from the person's OWN LinkedIn account, when they press a button and confirm.
 * This is the only thing in Career that writes to LinkedIn. It is deliberately small and goes through the existing parts, adding no new limit and removing none:
 *
 *   - the note is the saved AI draft the person saw (never text from the request), at most LinkedIn's own 300 characters, and passes the same message checks as
 *     the Message Library (lib/template-checks: no stray {braces} or unknown variables);
 *   - the send is lib/unipile sendLinkedInInvite, the call every campaign connection request uses, from the person's own account only;
 *   - the account's own daily connection budget is respected (effectiveDaily, from its weekly connection limit) and the send is counted in its daily metrics
 *     (connections_sent) by the same call a campaign's connection request uses, so a campaign on the same account sees it; it also spends one call of the shared per-account daily LinkedIn cap;
 *   - one note per person: the contact is claimed (to_contact -> contacted) before the call, so a double click cannot send twice, and given back if LinkedIn
 *     refuses. No list, no loop, no bulk: one contact id per request.
 */
import { queryOne } from "@plutomis/db";
import { effectiveDaily, getDailyMetric } from "../../lib/daily-metrics.js";
import { incrementCampaignMetric } from "../increment-campaign-metric.service.js";
import { channelLimit, checkTemplate, templateErrors } from "../../lib/template-checks.js";
import { sendLinkedInInvite } from "../../lib/unipile.js";
import { classifyUnipileError } from "../../lib/linkedin-limits.js";
import { spendCall } from "../daily-leads/daily-leads.service.js";
import { CrmError, badRequest, requireWrite, type CrmContext } from "../crm/common.js";
import { claimContactStatus, contactRow, contactView, recordContactEvent } from "./store.js";
import { linkedinFailure, requireOwnAccount } from "./linkedin.js";

export type SendInvite = (p: { profile_id: string; account_id: string; message: string }) => Promise<{ ok: boolean; status?: number; body?: any; data?: any }>;

export const realSendInvite: SendInvite = (p) => (sendLinkedInInvite as any)(p);

const readNote = (draft: unknown): string => {
    try {
        const d = typeof draft === "string" ? JSON.parse(draft) : draft;
        return typeof (d as any)?.note === "string" ? (d as any).note.trim() : "";
    } catch {
        return "";
    }
}

export async function sendContactNote(ctx: CrmContext, contactId: string, invite: SendInvite = realSendInvite, log?: any) {
    requireWrite(ctx);
    const c = await contactRow(ctx, contactId);
    const text = readNote(c.note_draft);
    if (!text) throw badRequest("Write a note for this person first");
    if (c.status !== "to_contact") throw new CrmError(409, "already_contacted", `${c.name} is already marked as ${String(c.status).replace("_", " ")}. One note per person.`);
    if (!c.provider_id) throw badRequest("This person has no LinkedIn id, so a note cannot be sent");
    const limit = channelLimit("connection_request");
    if (text.length > limit.hard) throw badRequest(`A connection note can be at most ${limit.hard} characters`);
    const errors = templateErrors(checkTemplate({ message: text, type: "connection_request" }));
    if (errors.length) throw badRequest(errors[0].message);

    const account = await requireOwnAccount(ctx);
    const row = await queryOne<any>("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account.id]);
    if (row) {
        const daily = effectiveDaily(row, "connection", log);
        let metrics: any = row.daily_metrics;
        if (getDailyMetric(metrics, "connections_sent") >= daily) {
            throw new CrmError(429, "daily_limit", `Your LinkedIn account has reached today's safe number of connection requests (${daily}). Try again tomorrow.`);
        }
    }

    // claim the person first (one note each, and a double click cannot send twice), give them back if LinkedIn does not take it
    if (!(await claimContactStatus(ctx, contactId, "to_contact", "contacted"))) throw new CrmError(409, "already_contacted", `${c.name} was just contacted. One note per person.`);
    const giveBack = () => claimContactStatus(ctx, contactId, "contacted", "to_contact").catch(() => false);
    try {
        await spendCall(account.account_id);
    } catch (err) {
        await giveBack();
        throw linkedinFailure(classifyUnipileError(err) ?? err);
    }
    let res: Awaited<ReturnType<SendInvite>>;
    try {
        res = await invite({ profile_id: String(c.provider_id), account_id: account.account_id, message: text });
    } catch (err) {
        await giveBack();
        log?.warn?.({ err: String((err as any)?.message ?? err) }, "[career] the note could not be sent");
        throw new CrmError(503, "linkedin_error", "LinkedIn could not be reached. Nothing was sent.");
    }
    if (!res.ok) {
        const type = String(res.body?.type ?? "");
        if (res.status === 422 && type === "errors/already_invited_recently") {
            // an invitation is already out: that is what "contacted" says
            throw new CrmError(409, "already_invited", `You already sent ${c.name} a connection request recently.`);
        }
        await giveBack();
        if (res.status === 422 && type === "errors/already_connected") throw new CrmError(409, "already_connected", `You are already connected to ${c.name}. Send them a message on LinkedIn.`);
        if (res.status === 429) throw new CrmError(429, "linkedin_rate_limited", "LinkedIn asked us to slow down. Try again in an hour.");
        if (res.status === 422 || res.status === 403 || type.includes("not_authorized") || type.includes("not_allowed")) throw new CrmError(409, "not_allowed", "LinkedIn does not let you send a note to this person. Open their profile and try there.");
        log?.warn?.({ status: res.status, type }, "[career] LinkedIn refused the note");
        throw new CrmError(503, "linkedin_error", "LinkedIn did not accept the note. Nothing was sent.");
    }
    // the same single-source tick a campaign's connection request makes (no campaign here: only the account's daily counter moves)
    await incrementCampaignMetric(null, { metric_name: "invites_sent", account_id: account.id }, log ?? console);
    await recordContactEvent(ctx, String(c.application_id), `Sent a connection note to ${c.name}`);
    return { sent: true, contact: await contactView(ctx, contactId) };
}
