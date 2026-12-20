/**
 * Unipile email (v1 REST) behind four small functions. The response shapes follow Unipile's public documentation and were NOT
 * verified against a live account (none is available here): every field is read defensively, and a missing one degrades to an empty
 * value. A real-account run must check: list paging (`cursor`), the `role` filter, the send body and the attachment download.
 */
import { getUnipileConfig, unipileFetch } from "./unipile.js";
import { parseAddressList } from "./email-inbox.js";
import type { NormalizedEmail, OutgoingEmail } from "../services/inbox/email/types.js";
import { LinkedInServiceError } from "./provider-errors.js";

const attendee = (a: any) => (a && typeof a === "object" ? { address: a.identifier ?? a.email ?? a.address, name: a.display_name ?? a.name } : null);
const attendees = (list: any) => parseAddressList((Array.isArray(list) ? list : []).map(attendee).filter(Boolean));

/** Out of office and other automatic answers: the Auto-Submitted / Precedence headers when Unipile returns them, else the usual subject prefixes. UNVERIFIED which headers Unipile exposes. */
export function isAutoReply(raw: any): boolean {
    const headers: { name?: string; value?: string }[] = Array.isArray(raw?.headers) ? raw.headers : [];
    const h = (n: string) => String(headers.find((x) => String(x?.name ?? "").toLowerCase() === n)?.value ?? "").toLowerCase();
    if (h("auto-submitted") && h("auto-submitted") !== "no") return true;
    if (["bulk", "auto_reply", "junk"].includes(h("precedence"))) return true;
    return /^\s*(automatic reply|auto(matic)?[- ]?reply|auto:|out of office|abwesenheit|vacation)/i.test(String(raw?.subject ?? ""));
}

export function mapUnipileEmail(raw: any): NormalizedEmail | null {
    if (!raw || typeof raw !== "object" || !raw.id) return null;
    const role = String(raw.role ?? "").toLowerCase();
    const from = attendees([raw.from_attendee])[0] ?? null;
    const date = new Date(raw.date ?? raw.received_at ?? Date.now());
    return {
        source: "unipile",
        providerId: String(raw.id),
        messageId: raw.message_id ?? null,
        inReplyTo: raw.in_reply_to?.message_id ?? null,
        references: null,
        threadId: raw.thread_id ? String(raw.thread_id) : null,
        from,
        to: attendees(raw.to_attendees),
        cc: attendees(raw.cc_attendees),
        bcc: attendees(raw.bcc_attendees),
        subject: raw.subject ?? null,
        text: raw.body_plain ?? null,
        html: raw.body ?? null,
        date: Number.isNaN(date.getTime()) ? new Date() : date,
        folder: role === "sent" ? "sent" : role === "inbox" ? "inbox" : "other",
        ...(isAutoReply(raw) ? { autoReply: true } : {}),
        attachments: (Array.isArray(raw.attachments) ? raw.attachments : []).map((a: any) => ({
            name: String(a?.name ?? a?.filename ?? "attachment").slice(0, 255),
            mime: a?.mime ?? a?.content_type ?? null,
            size: Number(a?.size ?? 0) || 0,
            contentId: a?.cid ?? a?.content_id ?? null,
            inline: !!a?.inline,
            providerRef: a?.id ? String(a.id) : null,
        })),
    };
}

export async function listUnipileEmails(accountId: string, opts: { since: Date; limit: number; cursor?: string | null; role?: "inbox" | "sent" }) {
    const params = new URLSearchParams({ account_id: accountId, limit: String(Math.min(Math.max(opts.limit, 1), 100)), after: opts.since.toISOString() });
    if (opts.role) params.set("role", opts.role);
    if (opts.cursor) params.set("cursor", opts.cursor);
    const data: any = await unipileFetch(`/api/v1/emails?${params.toString()}`);
    return { items: (data?.items ?? []).map(mapUnipileEmail).filter(Boolean) as NormalizedEmail[], cursor: (data?.cursor as string | null) ?? null };
}

export async function getUnipileEmail(accountId: string, emailId: string) {
    const data: any = await unipileFetch(`/api/v1/emails/${encodeURIComponent(emailId)}?account_id=${encodeURIComponent(accountId)}`);
    return mapUnipileEmail(data);
}

export async function sendUnipileEmail(accountId: string, m: OutgoingEmail): Promise<{ providerId: string | null; messageId: string | null }> {
    const who = (list: { address: string; name?: string | null }[]) => list.map((a) => ({ identifier: a.address, ...(a.name ? { display_name: a.name } : {}) }));
    const fields = {
        account_id: accountId,
        subject: m.subject,
        body: m.html,
        to: who(m.to),
        ...(m.cc.length ? { cc: who(m.cc) } : {}),
        ...(m.bcc.length ? { bcc: who(m.bcc) } : {}),
        ...(m.replyToProviderId ? { reply_to: m.replyToProviderId } : {}),
        // Threading: `reply_to` (the provider id of the message answered) is how Unipile threads a reply. The standard headers are sent as well so a
        // mail client threads it even if `reply_to` is ignored. UNVERIFIED: whether Unipile's send accepts `custom_headers` (name/value pairs).
        // List-Unsubscribe and List-Unsubscribe-Post of a cold mail (m.headers) go the same way.
        ...(m.inReplyTo || m.references?.length || (m.headers && Object.keys(m.headers).length)
            ? { custom_headers: [
                ...(m.inReplyTo ? [{ name: "In-Reply-To", value: m.inReplyTo }] : []),
                ...(m.references?.length ? [{ name: "References", value: m.references.join(" ") }] : []),
                ...Object.entries(m.headers ?? {}).map(([name, value]) => ({ name, value })),
            ] }
            : {}),
    };
    let data: any;
    if (m.attachments?.length) {
        // Unipile's send-email guide: multipart/form-data, the recipients as JSON text fields, each file as an `attachments` part. The content type
        // header is left to fetch so the multipart boundary is set.
        const form = new FormData();
        for (const [k, v] of Object.entries(fields)) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
        for (const a of m.attachments) form.append("attachments", new Blob([new Uint8Array(a.content)], { type: a.contentType }), a.filename);
        data = await unipileFetch(`/api/v1/emails`, { method: "POST", body: form });
    } else {
        data = await unipileFetch(`/api/v1/emails`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) });
    }
    return { providerId: data?.provider_id ?? data?.id ?? null, messageId: data?.message_id ?? null };
}

export async function fetchUnipileAttachment(accountId: string, emailId: string, attachmentId: string) {
    const { apiKey, apiUrl } = getUnipileConfig();
    const res = await fetch(`${apiUrl}/api/v1/emails/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}?account_id=${encodeURIComponent(accountId)}`, { headers: { "X-API-KEY": apiKey } });
    if (!res.ok) throw new LinkedInServiceError(res.status, "", "email");
    const bytes = Buffer.from(await res.arrayBuffer());
    return { bytes, mime: res.headers.get("content-type"), name: null as string | null };
}
