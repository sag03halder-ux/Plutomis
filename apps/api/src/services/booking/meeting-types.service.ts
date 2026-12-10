/**
 * Meeting types (migration 46): what can be booked. Permissions: viewers read, a member manages the types they host,
 * owner and admin manage all. A type with `link_only_url` is in link-only mode: no slots are computed, the entry point is
 * that URL. Soft deleted types stay readable by id for old bookings but are never offered.
 */
import { randomUUID } from "node:crypto";
import { query, queryOne } from "@plutomis/db";
import { checkLocation } from "../../lib/booking-schemas.js";
import { BookingError, forbidden, invalid, isDuplicateKey, isoOrNull, notFound, withTransaction, type BookingCtx } from "./common.js";
import { assertCanManageUser, assertWorkspaceMember, isAdminRole, requireWriter } from "./schedules.service.js";

export type MeetingTypeRow = {
    id: string;
    workspace_id: string;
    host_user_id: string | null;
    team_id: string | null;
    schedule_id: string | null;
    name: string;
    slug: string;
    description: string | null;
    duration_min: number;
    slot_step_min: number;
    buffer_before_min: number | null;
    buffer_after_min: number | null;
    min_notice_min: number | null;
    location_kind: string;
    location_value: string | null;
    link_only_url: string | null;
    questions_json: string | null;
    is_active: number;
    is_bot_default: number;
    segment_ids?: string | null;
    version: number;
    deleted_at: unknown;
    created_at: unknown;
    updated_at: unknown;
};

/** The ICP segment ids a meeting type is for (migration 67). Empty = any lead. Unreadable stored text reads as empty. */
export function parseSegmentIds(value: unknown): string[] {
    if (Array.isArray(value)) return value.map(String);
    if (typeof value !== "string" || !value) return [];
    try {
        const v = JSON.parse(value);
        return Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 12) : [];
    } catch {
        return [];
    }
}

/** Every segment id must be a segment of THIS workspace; a foreign and a missing id are the same 404. Returns the cleaned, de-duplicated list. */
async function checkSegmentIds(workspaceId: string, ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const rows = (await query(`SELECT id FROM business_icp_segments WHERE workspace_id = ? AND id IN (${unique.map(() => "?").join(",")})`, [workspaceId, ...unique])) as any[];
    if (rows.length !== unique.length) throw notFound("Segment");
    return unique;
}

export function shapeMeetingType(r: MeetingTypeRow) {
    let questions: unknown[] = [];
    try {
        questions = r.questions_json ? JSON.parse(r.questions_json) : [];
    } catch {
        questions = [];
    }
    return {
        id: r.id,
        host_user_id: r.host_user_id,
        team_id: r.team_id,
        schedule_id: r.schedule_id,
        name: r.name,
        slug: r.slug,
        description: r.description,
        duration_min: Number(r.duration_min),
        slot_step_min: Number(r.slot_step_min),
        buffer_before_min: r.buffer_before_min === null ? null : Number(r.buffer_before_min),
        buffer_after_min: r.buffer_after_min === null ? null : Number(r.buffer_after_min),
        min_notice_min: r.min_notice_min === null ? null : Number(r.min_notice_min),
        location_kind: r.location_kind,
        location_value: r.location_value,
        link_only_url: r.link_only_url,
        link_only: !!r.link_only_url,
        questions,
        is_active: Number(r.is_active) === 1,
        is_bot_default: Number(r.is_bot_default) === 1,
        segment_ids: parseSegmentIds(r.segment_ids),
        version: Number(r.version),
        created_at: isoOrNull(r.created_at),
        updated_at: isoOrNull(r.updated_at),
    };
}

/** Loads a type by id inside the workspace; a missing, foreign or (unless allowed) deleted id is the same 404. */
export async function loadMeetingType(workspaceId: string, id: string, opts: { includeDeleted?: boolean } = {}): Promise<MeetingTypeRow> {
    const row = (await queryOne(`SELECT * FROM meeting_types WHERE workspace_id = ? AND id = ?${opts.includeDeleted ? "" : " AND deleted_at IS NULL"}`, [workspaceId, id])) as MeetingTypeRow | null;
    if (!row) throw notFound("Meeting type");
    return row;
}

const slugify = (name: string) =>
    name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "meeting";

async function canManage(ctx: BookingCtx, hostUserId: string | null) {
    requireWriter(ctx);
    if (isAdminRole(ctx.role)) return;
    if (hostUserId !== ctx.userId) throw forbidden("You can only manage meeting types you host");
}

export async function listMeetingTypes(ctx: BookingCtx, filter: { host_user_id?: string; active?: boolean } = {}) {
    const params: (string | number)[] = [ctx.workspaceId];
    let where = "workspace_id = ? AND deleted_at IS NULL";
    if (filter.host_user_id) {
        where += " AND host_user_id = ?";
        params.push(filter.host_user_id);
    }
    if (filter.active !== undefined) {
        where += " AND is_active = ?";
        params.push(filter.active ? 1 : 0);
    }
    const rows = (await query(`SELECT * FROM meeting_types WHERE ${where} ORDER BY name LIMIT 200`, params)) as MeetingTypeRow[];
    return rows.map(shapeMeetingType);
}

export async function getMeetingType(ctx: BookingCtx, id: string) {
    return shapeMeetingType(await loadMeetingType(ctx.workspaceId, id));
}

async function checkScheduleOwner(workspaceId: string, scheduleId: string | null | undefined, hostUserId: string | null) {
    if (!scheduleId) return;
    const s = (await queryOne(`SELECT user_id FROM availability_schedules WHERE workspace_id = ? AND id = ?`, [workspaceId, scheduleId])) as any;
    if (!s) throw notFound("Schedule");
    if (hostUserId && s.user_id !== hostUserId) throw invalid("schedule_id", "The schedule belongs to a different host");
}

function validateShape(kind: string, value: string | null | undefined) {
    const problem = checkLocation(kind, value);
    if (problem) throw invalid("location_value", problem);
}

export async function createMeetingType(ctx: BookingCtx, body: any) {
    const hostUserId: string | null = body.host_user_id === undefined ? ctx.userId : body.host_user_id;
    if (hostUserId === null && !body.team_id) throw invalid("host_user_id", "A meeting type needs a host");
    await canManage(ctx, hostUserId);
    if (hostUserId) {
        await assertCanManageUser(ctx, hostUserId);
        await assertWorkspaceMember(ctx.workspaceId, hostUserId);
    }
    await checkScheduleOwner(ctx.workspaceId, body.schedule_id, hostUserId);
    const kind: string = body.location_kind ?? "meet";
    const linkOnlyUrl: string | null = body.link_only_url ?? null;
    // a link-only type has no location of its own; the external page decides
    const value: string | null = linkOnlyUrl ? null : body.location_value?.trim() || null;
    if (!linkOnlyUrl) validateShape(kind, value);
    const baseSlug: string = body.slug ?? slugify(body.name);
    const id = randomUUID();
    const segmentIds: string[] | undefined = body.segment_ids === undefined ? undefined : await checkSegmentIds(ctx.workspaceId, body.segment_ids);
    for (let attempt = 0; attempt < 10; attempt++) {
        // -2, -3 ... first; after five misses a random suffix, so a popular name never runs out of slugs
        const slug = attempt === 0 ? baseSlug : attempt < 5 ? `${baseSlug.slice(0, 70)}-${attempt + 1}` : `${baseSlug.slice(0, 70)}-${randomUUID().slice(0, 6)}`;
        try {
            await withTransaction(async (tx) => {
                if (body.is_bot_default === true) await tx.query(`UPDATE meeting_types SET is_bot_default = 0 WHERE workspace_id = ?`, [ctx.workspaceId]);
                await tx.query(
                    `INSERT INTO meeting_types (id, workspace_id, host_user_id, team_id, schedule_id, name, slug, description, duration_min, slot_step_min, buffer_before_min, buffer_after_min, min_notice_min,
             location_kind, location_value, link_only_url, questions_json, is_active, is_bot_default, created_by_user_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        id, ctx.workspaceId, hostUserId, body.team_id ?? null, body.schedule_id ?? null, body.name, slug, body.description ?? null, body.duration_min, body.slot_step_min ?? 30,
                        body.buffer_before_min ?? null, body.buffer_after_min ?? null, body.min_notice_min ?? null, kind, value, linkOnlyUrl, JSON.stringify(body.questions ?? []),
                        body.is_active === false ? 0 : 1, body.is_bot_default === true ? 1 : 0, ctx.userId,
                    ],
                );
                // only written when given, so the booking engine also works on a database that has not had migration 67 yet
                if (segmentIds !== undefined) await tx.query(`UPDATE meeting_types SET segment_ids = ? WHERE workspace_id = ? AND id = ?`, [segmentIds.length ? JSON.stringify(segmentIds) : null, ctx.workspaceId, id]);
            });
            return getMeetingType(ctx, id);
        } catch (err) {
            if (!isDuplicateKey(err)) throw err;
            if (body.slug) throw new BookingError(409, "slug_taken", "That slug is already used by another meeting type");
        }
    }
    throw new BookingError(409, "slug_taken", "Could not find a free slug");
}

export async function updateMeetingType(ctx: BookingCtx, id: string, body: any) {
    const row = await loadMeetingType(ctx.workspaceId, id);
    await canManage(ctx, row.host_user_id);
    if (body.version !== undefined && Number(body.version) !== Number(row.version)) {
        throw new BookingError(409, "stale", "This meeting type was changed by someone else", { data: { meeting_type: shapeMeetingType(row) } });
    }
    const hostUserId = body.host_user_id === undefined ? row.host_user_id : body.host_user_id;
    if (body.host_user_id !== undefined && body.host_user_id !== null && body.host_user_id !== row.host_user_id) {
        await assertCanManageUser(ctx, body.host_user_id);
        await assertWorkspaceMember(ctx.workspaceId, body.host_user_id);
    }
    if (hostUserId === null && !(body.team_id ?? row.team_id)) throw invalid("host_user_id", "A meeting type needs a host");
    if (body.schedule_id !== undefined) await checkScheduleOwner(ctx.workspaceId, body.schedule_id, hostUserId);
    const kind: string = body.location_kind ?? row.location_kind;
    const linkOnlyUrl: string | null = body.link_only_url === undefined ? row.link_only_url : body.link_only_url;
    const value: string | null = linkOnlyUrl ? null : body.location_value === undefined ? row.location_value : body.location_value?.trim() || null;
    if (!linkOnlyUrl) validateShape(kind, value);
    const segmentIds: string[] | undefined = body.segment_ids === undefined ? undefined : await checkSegmentIds(ctx.workspaceId, body.segment_ids);
    const next = {
        name: body.name ?? row.name,
        slug: body.slug ?? row.slug,
        description: body.description === undefined ? row.description : body.description,
        duration_min: body.duration_min ?? row.duration_min,
        slot_step_min: body.slot_step_min ?? row.slot_step_min,
        buffer_before_min: body.buffer_before_min === undefined ? row.buffer_before_min : body.buffer_before_min,
        buffer_after_min: body.buffer_after_min === undefined ? row.buffer_after_min : body.buffer_after_min,
        min_notice_min: body.min_notice_min === undefined ? row.min_notice_min : body.min_notice_min,
        questions_json: body.questions === undefined ? row.questions_json : JSON.stringify(body.questions),
        is_active: body.is_active === undefined ? row.is_active : body.is_active ? 1 : 0,
        is_bot_default: body.is_bot_default === undefined ? row.is_bot_default : body.is_bot_default ? 1 : 0,
        schedule_id: body.schedule_id === undefined ? row.schedule_id : body.schedule_id,
        team_id: body.team_id === undefined ? row.team_id : body.team_id,
    };
    try {
        const changed = await withTransaction(async (tx) => {
            if (next.is_bot_default === 1) await tx.query(`UPDATE meeting_types SET is_bot_default = 0 WHERE workspace_id = ? AND id <> ?`, [ctx.workspaceId, id]);
            const res: any = await tx.query(
                `UPDATE meeting_types SET name = ?, slug = ?, description = ?, duration_min = ?, slot_step_min = ?, buffer_before_min = ?, buffer_after_min = ?, min_notice_min = ?,
           location_kind = ?, location_value = ?, link_only_url = ?, questions_json = ?, is_active = ?, is_bot_default = ?, schedule_id = ?, team_id = ?, host_user_id = ?, version = version + 1
         WHERE workspace_id = ? AND id = ? AND version = ?`,
                [next.name, next.slug, next.description, next.duration_min, next.slot_step_min, next.buffer_before_min, next.buffer_after_min, next.min_notice_min, kind, value, linkOnlyUrl,
                    next.questions_json, next.is_active, next.is_bot_default, next.schedule_id, next.team_id, hostUserId, ctx.workspaceId, id, row.version],
            );
            const ok = Number(res.affectedRows ?? 0) > 0;
            if (ok && segmentIds !== undefined) await tx.query(`UPDATE meeting_types SET segment_ids = ? WHERE workspace_id = ? AND id = ?`, [segmentIds.length ? JSON.stringify(segmentIds) : null, ctx.workspaceId, id]);
            return ok;
        });
        if (!changed) throw new BookingError(409, "stale", "This meeting type was changed by someone else");
    } catch (err) {
        if (isDuplicateKey(err)) throw new BookingError(409, "slug_taken", "That slug is already used by another meeting type");
        throw err;
    }
    return getMeetingType(ctx, id);
}

export async function deleteMeetingType(ctx: BookingCtx, id: string) {
    const row = await loadMeetingType(ctx.workspaceId, id);
    await canManage(ctx, row.host_user_id);
    const upcoming = (await queryOne(
        `SELECT id FROM bookings WHERE workspace_id = ? AND meeting_type_id = ? AND status IN ('pending','confirmed','needs_attention') AND ends_at > UTC_TIMESTAMP(3)`,
        [ctx.workspaceId, id],
    )) as any;
    if (upcoming) throw new BookingError(409, "in_use", "This meeting type has upcoming meetings; cancel them first");
    // free the slug so it can be reused; the row stays for old bookings
    await query(`UPDATE meeting_types SET deleted_at = UTC_TIMESTAMP(3), is_active = 0, is_bot_default = 0, slug = CONCAT(LEFT(slug, 60), '-del-', LEFT(id, 8)) WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
}
