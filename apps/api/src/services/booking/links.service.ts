/**
 * Lead-bound booking links and the public booking entry points (`resolve`, `book`).
 *
 * A link is an unguessable 256-bit token shown once; only its SHA-256 is stored and every lookup also compares the digests
 * in constant time. It is bound to one lead and one meeting type, expires, can be single or multi use, and can be revoked.
 * Every way a link can be invalid (unknown, expired, used up, revoked, tampered) gives the same answer to the public caller.
 * Public responses carry no internal ids: the host's display name, the meeting type's name and the slots in the visitor's zone.
 */
import { execute, queryOne } from "@plutomis/db";
import { memberRefs } from "../tasks.service.js";
import { BookingError, fromDb, icsMac, invalid, newToken, normalizeEmail, notFound, parseIcsToken, safeEqualHex, sha256Hex, signIcsToken, toDb, type BookingActor } from "./common.js";
import { createBooking, shapeBooking, type BookingResult } from "./bookings.service.js";
import { loadMeetingType } from "./meeting-types.service.js";
import { assertLeadPerson } from "./refs.js";
import { signManageToken } from "./manage-token.js";
import { loadHostSchedule } from "./schedules.service.js";
import { computeSlots, slotTokenMatches, type SlotsResult } from "./slots.service.js";
import { MS, assertIanaTimeZone } from "./tz.js";

export const LINK_DEFAULTS = { expiresInHours: 7 * 24, maxUses: 1 } as const;

export async function createBookingLink(
    workspaceId: string,
    input: { meetingTypeId: string; leadId: string; attendeeEmail?: string | null; expiresInHours?: number; maxUses?: number; actor: BookingActor },
    now = Date.now(),
) {
    const mt = await loadMeetingType(workspaceId, input.meetingTypeId);
    if (!Number(mt.is_active)) throw notFound("Meeting type");
    await assertLeadPerson(workspaceId, input.leadId);
    let email: string | null = null;
    if (input.attendeeEmail) {
        email = normalizeEmail(input.attendeeEmail);
        if (!email) throw invalid("attendee_email", "attendee_email must be a valid email address");
    }
    const hours = Math.min(Math.max(Math.trunc(input.expiresInHours ?? LINK_DEFAULTS.expiresInHours), 1), 24 * 90);
    const maxUses = Math.min(Math.max(Math.trunc(input.maxUses ?? LINK_DEFAULTS.maxUses), 1), 20);
    const { token, hash } = newToken("bkl");
    const id = crypto.randomUUID();
    const expiresAt = now + hours * 60 * MS.MINUTE;
    await execute(
        `INSERT INTO booking_links (id, workspace_id, meeting_type_id, lead_id, attendee_email, token_hash, expires_at, max_uses, created_by_type, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, workspaceId, mt.id, input.leadId, email, hash, toDb(expiresAt), maxUses, input.actor.type, input.actor.id ?? null],
    );
    // the token is returned once; it cannot be recovered from the database
    return { id, token, path: `/book/${token}`, expires_at: new Date(expiresAt).toISOString(), max_uses: maxUses };
}

export async function revokeBookingLink(workspaceId: string, id: string, now = Date.now()) {
    const res = await execute(`UPDATE booking_links SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL`, [toDb(now), workspaceId, id]);
    if ((res.affectedRows ?? 0) === 0) {
        const exists = await queryOne(`SELECT id FROM booking_links WHERE workspace_id = ? AND id = ?`, [workspaceId, id]);
        if (!exists) throw notFound("Link");
    }
}

export type ResolvedLink = { ok: true; link: any } | { ok: false; reason: "invalid" | "expired" | "revoked" | "used_up" };

/** Looks a token up. Callers on public routes must answer every `ok: false` the same way. */
export async function resolveBookingLink(token: unknown, now = Date.now()): Promise<ResolvedLink> {
    if (typeof token !== "string" || token.length < 20 || token.length > 200) return { ok: false, reason: "invalid" };
    const hash = sha256Hex(token);
    const row = (await queryOne(`SELECT * FROM booking_links WHERE token_hash = ?`, [hash])) as any;
    if (!row || !safeEqualHex(row.token_hash, hash)) return { ok: false, reason: "invalid" };
    if (row.revoked_at) return { ok: false, reason: "revoked" };
    if (fromDb(row.expires_at) <= now) return { ok: false, reason: "expired" };
    if (Number(row.used_count) >= Number(row.max_uses)) return { ok: false, reason: "used_up" };
    return { ok: true, link: row };
}

/** Atomically takes one use. False when another request took the last one first. */
async function consumeLink(linkId: string, now: number): Promise<boolean> {
    const res = await execute(
        `UPDATE booking_links SET used_count = used_count + 1 WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND used_count < max_uses`,
        [linkId, toDb(now)],
    );
    return (res.affectedRows ?? 0) > 0;
}
const returnUse = (linkId: string) => execute(`UPDATE booking_links SET used_count = GREATEST(used_count - 1, 0) WHERE id = ?`, [linkId]);

const PAGE_DEFAULT_DAYS = 14;

/** What a booking page needs, and nothing internal: host display name, meeting type, slots in the visitor's zone. */
export async function resolveLinkForPage(token: unknown, opts: { from?: string; to?: string; attendeeTimezone?: string }, now = Date.now()) {
    const r = await resolveBookingLink(token, now);
    if (!r.ok) throw notFound("Link");
    const link = r.link;
    const workspaceId = link.workspace_id as string;
    const mt = await loadMeetingType(workspaceId, link.meeting_type_id).catch(() => null);
    if (!mt || !Number(mt.is_active)) throw notFound("Link");
    const lead = (await queryOne(`SELECT name, first_name, last_name FROM leads WHERE workspace_id = ? AND id = ?`, [workspaceId, link.lead_id])) as any;
    const leadName = String(lead?.name || `${lead?.first_name ?? ""} ${lead?.last_name ?? ""}`).trim();
    let hostName: string | null = null;
    if (mt.host_user_id) hostName = (await memberRefs([mt.host_user_id])).get(mt.host_user_id)?.name ?? null;
    const loaded = mt.host_user_id ? await loadHostSchedule(workspaceId, mt.host_user_id, mt.schedule_id) : null;
    const tz = assertIanaTimeZone(opts.attendeeTimezone ?? loaded?.row.timezone ?? "UTC", "attendee_timezone");
    const from = opts.from ? Date.parse(opts.from) : now;
    const to = opts.to ? Date.parse(opts.to) : from + PAGE_DEFAULT_DAYS * 24 * 60 * MS.MINUTE;

    let entry: SlotsResult;
    if (mt.link_only_url) entry = { mode: "link_only", url: mt.link_only_url, slots: [], provider_degraded: false };
    else if (!mt.host_user_id) entry = { mode: "slots", slots: [], provider_degraded: false, host_timezone: null, attendee_timezone: tz };
    else entry = await computeSlots({ workspaceId, host: mt.host_user_id, meetingType: mt, from, to, attendeeTimezone: tz, now });

    let questions: unknown[] = [];
    try {
        questions = mt.questions_json ? JSON.parse(mt.questions_json) : [];
    } catch {
        questions = [];
    }
    return {
        host: { display_name: hostName ?? "Your host" },
        meeting_type: { name: mt.name, description: mt.description, duration_min: Number(mt.duration_min), location_kind: mt.location_kind, questions },
        mode: entry.mode,
        link_only_url: entry.mode === "link_only" ? entry.url : null,
        attendee_timezone: tz,
        attendee_prefill: { name: leadName || null, has_email: !!link.attendee_email },
        provider_degraded: entry.provider_degraded,
        slots: entry.slots.map((s) => ({ starts_at: s.starts_at, ends_at: s.ends_at, slot_token: s.slot_token, local: s.attendee_local })),
        expires_at: new Date(fromDb(link.expires_at)).toISOString(),
    };
}

export type PublicBookInput = { token: string; slotToken: string; startsAt: string; attendeeName: string; attendeeEmail?: string | null; attendeeTimezone: string; notes?: string | null; answers?: Record<string, string> };

/** POST /public/book: token + offered slot + attendee fields. Same failure for every bad token. */
export async function publicBook(input: PublicBookInput, now = Date.now()): Promise<{ booking: Awaited<ReturnType<typeof publicBookingView>>; created: boolean }> {
    const r = await resolveBookingLink(input.token, now);
    if (!r.ok) {
        // a single-use link that already produced THIS booking answers the retry with the same booking
        const hash = sha256Hex(input.token);
        const used = (await queryOne(`SELECT * FROM booking_links WHERE token_hash = ?`, [hash])) as any;
        if (used && r.reason === "used_up" && safeEqualHex(used.token_hash, hash)) {
            const startMs = Date.parse(input.startsAt);
            const prior = (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND idempotency_key = ?`, [used.workspace_id, `link:${used.id}:${startMs}`])) as any;
            if (prior) return { booking: await publicBookingView(used.workspace_id, prior), created: false };
        }
        throw notFound("Link");
    }
    const link = r.link;
    const workspaceId = link.workspace_id as string;
    const mt = await loadMeetingType(workspaceId, link.meeting_type_id).catch(() => null);
    if (!mt || !Number(mt.is_active) || !mt.host_user_id) throw notFound("Link");
    const startMs = Date.parse(input.startsAt);
    const endMs = startMs + Number(mt.duration_min) * MS.MINUTE;
    // the slot must be exactly one this system offered for this host and meeting type
    if (!slotTokenMatches(input.slotToken, workspaceId, mt.host_user_id, mt.id, startMs, endMs, now)) throw new BookingError(409, "slot_not_offered", "That time was not offered or is no longer available");
    const key = `link:${link.id}:${startMs}`;

    const attendeeEmail = input.attendeeEmail ? normalizeEmail(input.attendeeEmail) : null;
    if (input.attendeeEmail && !attendeeEmail) throw invalid("attendee_email", "attendee_email must be a valid email address");
    const email = attendeeEmail ?? link.attendee_email ?? null;

    // a retry of the same request gets the same booking and does not use up the link again
    const prior = (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND idempotency_key = ?`, [workspaceId, key])) as any;
    if (prior) return { booking: await publicBookingView(workspaceId, prior), created: false };

    if (!(await consumeLink(link.id, now))) throw notFound("Link");
    let result: BookingResult;
    try {
        result = await createBooking(
            workspaceId,
            {
                meetingTypeId: mt.id,
                startsAt: input.startsAt,
                attendeeName: input.attendeeName,
                attendeeEmail: email,
                // an address the visitor typed into the form is confirmed; one the host stored on the link is not
                attendeeEmailConfirmed: !!attendeeEmail,
                attendeeTimezone: input.attendeeTimezone,
                leadId: link.lead_id,
                notes: input.notes,
                answers: input.answers,
                source: "booking_page",
                idempotencyKey: key,
                offeredSlotToken: input.slotToken,
                actor: { type: "contact", id: `lead:${link.lead_id}` },
            },
            { now },
        );
    } catch (err) {
        await returnUse(link.id).catch(() => undefined);
        throw err;
    }
    if (!result.created) await returnUse(link.id).catch(() => undefined);
    const row = (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND id = ?`, [workspaceId, result.booking.id])) as any;
    return { booking: await publicBookingView(workspaceId, row), created: result.created };
}

/** The confirmation a public visitor gets: no ids, a signed ICS link, and only what they need to show up. */
export async function publicBookingView(workspaceId: string, row: any) {
    const b = shapeBooking(row);
    const mt = await loadMeetingType(workspaceId, row.meeting_type_id, { includeDeleted: true }).catch(() => null);
    const host = (await memberRefs([row.host_user_id])).get(row.host_user_id);
    const expires = Math.max(fromDb(row.ends_at), Date.now()) + 30 * 24 * 60 * MS.MINUTE;
    return {
        status: b.status === "confirmed" || b.status === "pending" || b.status === "needs_attention" ? (b.status === "confirmed" ? "confirmed" : "received") : b.status,
        starts_at: b.starts_at,
        ends_at: b.ends_at,
        meeting_type: mt?.name ?? null,
        host: host?.name ?? null,
        location: b.location,
        meet_url: b.meet_url,
        attendee_timezone: b.attendee.timezone,
        ics_path: `/api/v1/booking/public/ics/${signIcsToken(workspaceId, b.id, expires)}`,
        // opaque token for the visitor's own page to move or cancel the meeting (routes under /public/manage)
        manage_token: signManageToken(b.id, expires),
    };
}

/** The booking an ICS token names, or null for anything that is not a genuine, unexpired token (tampered, expired, unknown: all the same). */
export async function verifyIcsToken(token: string, now = Date.now()): Promise<{ workspaceId: string; bookingId: string } | null> {
    const p = parseIcsToken(token, now);
    if (!p) return null;
    const row = (await queryOne(`SELECT workspace_id FROM bookings WHERE id = ?`, [p.bookingId])) as { workspace_id: string } | null;
    if (!row) return null;
    // compare the MACs as hex of equal length in constant time
    const expected = Buffer.from(icsMac(row.workspace_id, p.bookingId, p.expiresAtMs), "base64url").toString("hex");
    const given = Buffer.from(p.mac, "base64url").toString("hex");
    return safeEqualHex(expected, given) ? { workspaceId: row.workspace_id, bookingId: p.bookingId } : null;
}
export { signIcsToken };
