/**
 * Slot holds: a soft reservation while a lead decides. Google has no hold primitive, so holds live in slot_holds and block
 * the slot for everyone except the lead who owns it. TTL 24 hours for a chat proposal, 10 minutes on a booking page.
 * Caps (per host 6, per lead 3) stop a burst of outreach from starving a calendar. Only a hash of the hold token is stored.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { BookingError, invalid, newToken, notFound, safeEqualHex, sha256Hex, toDb, withTransaction, type BookingActor } from "./common.js";
import { ensureHostLockRow, findBookingConflict, findHolds, lockHost } from "./locking.js";
import { loadMeetingType } from "./meeting-types.service.js";
import { assertLeadPerson } from "./refs.js";
import { loadHostSchedule } from "./schedules.service.js";
import { effectiveSchedule, isSlotAvailable, slotTokenMatches } from "./slots.service.js";
import { MS } from "./tz.js";

export const HOLD_LIMITS = { perHost: 6, perLead: 3, maxTtlMin: 72 * 60, defaultTtlMin: 24 * 60 } as const;

export type HoldOut = { id: string; meeting_type_id: string; host_user_id: string; lead_id: string | null; starts_at: string; ends_at: string; expires_at: string };

export async function createHold(
    workspaceId: string,
    input: { meetingTypeId: string; startsAt: string; leadId?: string | null; ttlMinutes?: number; offeredSlotToken?: string; actor: BookingActor },
    now = Date.now(),
): Promise<{ hold: HoldOut; token: string }> {
    const mt = await loadMeetingType(workspaceId, input.meetingTypeId);
    if (!Number(mt.is_active)) throw notFound("Meeting type");
    if (mt.link_only_url) throw invalid("meeting_type_id", "A link-only meeting type has no slots to hold");
    if (!mt.host_user_id) throw invalid("meeting_type_id", "This meeting type has no host");
    const hostUserId = mt.host_user_id;
    await assertLeadPerson(workspaceId, input.leadId);
    const startMs = Date.parse(input.startsAt);
    if (!Number.isFinite(startMs) || startMs % MS.MINUTE !== 0) throw invalid("starts_at", "starts_at must be a whole minute");
    const endMs = startMs + Number(mt.duration_min) * MS.MINUTE;
    const ttl = Math.min(Math.max(Math.trunc(input.ttlMinutes ?? HOLD_LIMITS.defaultTtlMin), 1), HOLD_LIMITS.maxTtlMin);

    const offered = input.offeredSlotToken ? slotTokenMatches(input.offeredSlotToken, workspaceId, hostUserId, mt.id, startMs, endMs, now) : await isSlotAvailable({ workspaceId, host: hostUserId, meetingType: mt, attendeeTimezone: "UTC", startMs, now });
    if (!offered) throw new BookingError(409, "slot_not_offered", "That time is not available");

    const loaded = await loadHostSchedule(workspaceId, hostUserId, mt.schedule_id);
    const gapMs = loaded ? Math.max(effectiveSchedule(loaded.engine, mt).bufferBeforeMin, effectiveSchedule(loaded.engine, mt).bufferAfterMin) * MS.MINUTE : 0;
    const { token, hash } = newToken("hold");
    const id = randomUUID();
    await ensureHostLockRow(workspaceId, hostUserId);
    await withTransaction(async (tx) => {
        await lockHost(tx, workspaceId, hostUserId);
        if (await findBookingConflict(tx, workspaceId, hostUserId, startMs, endMs, gapMs)) throw new BookingError(409, "slot_unavailable", "That time was just taken");
        const clash = await findHolds(tx, workspaceId, hostUserId, startMs, endMs, gapMs, now);
        if (clash.some((h) => !(input.leadId && h.lead_id === input.leadId))) throw new BookingError(409, "slot_held", "That time is held for someone else");
        const hostCount = await tx.query(`SELECT COUNT(*) AS n FROM slot_holds WHERE workspace_id = ? AND host_user_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ?`, [workspaceId, hostUserId, toDb(now)]);
        if (Number(hostCount[0].n) >= HOLD_LIMITS.perHost) throw new BookingError(409, "hold_limit", "This host already has the maximum number of open holds");
        if (input.leadId) {
            const leadCount = await tx.query(`SELECT COUNT(*) AS n FROM slot_holds WHERE workspace_id = ? AND lead_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ?`, [workspaceId, input.leadId, toDb(now)]);
            if (Number(leadCount[0].n) >= HOLD_LIMITS.perLead) throw new BookingError(409, "hold_limit", "This lead already has the maximum number of open holds");
        }
        await tx.query(
            `INSERT INTO slot_holds (id, workspace_id, host_user_id, meeting_type_id, lead_id, starts_at, ends_at, expires_at, token_hash, created_by_type, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, workspaceId, hostUserId, mt.id, input.leadId ?? null, toDb(startMs), toDb(endMs), toDb(now + ttl * MS.MINUTE), hash, input.actor.type, input.actor.id ?? null],
        );
    });
    return { hold: { id, meeting_type_id: mt.id, host_user_id: hostUserId, lead_id: input.leadId ?? null, starts_at: new Date(startMs).toISOString(), ends_at: new Date(endMs).toISOString(), expires_at: new Date(now + ttl * MS.MINUTE).toISOString() }, token };
}

/** Releases a hold by its token or id; idempotent. Returns whether this call released it. */
export async function releaseHold(workspaceId: string, ref: { token?: string; id?: string }, reason = "released", now = Date.now()): Promise<boolean> {
    if (!ref.token && !ref.id) throw invalid("token", "token or id is required");
    const row = (ref.token
        ? await queryOne(`SELECT id, token_hash, released_at FROM slot_holds WHERE token_hash = ? AND workspace_id = ?`, [sha256Hex(ref.token), workspaceId])
        : await queryOne(`SELECT id, token_hash, released_at FROM slot_holds WHERE id = ? AND workspace_id = ?`, [ref.id!, workspaceId])) as any;
    if (!row) throw notFound("Hold");
    if (ref.token && !safeEqualHex(row.token_hash, sha256Hex(ref.token))) throw notFound("Hold");
    const res = await execute(`UPDATE slot_holds SET released_at = ?, release_reason = ? WHERE workspace_id = ? AND id = ? AND released_at IS NULL`, [toDb(now), reason, workspaceId, row.id]);
    return (res.affectedRows ?? 0) > 0;
}

/** Sweeper step: releases every hold whose time is up, across workspaces. */
export async function expireHolds(now = Date.now()): Promise<number> {
    const res = await execute(`UPDATE slot_holds SET released_at = ?, release_reason = 'expired' WHERE released_at IS NULL AND booking_id IS NULL AND expires_at <= ?`, [toDb(now), toDb(now)]);
    return res.affectedRows ?? 0;
}

export async function listActiveHolds(workspaceId: string, hostUserId: string, now = Date.now()) {
    return (await query(`SELECT id, lead_id, starts_at, ends_at, expires_at FROM slot_holds WHERE workspace_id = ? AND host_user_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ? ORDER BY starts_at`, [workspaceId, hostUserId, toDb(now)])) as any[];
}
