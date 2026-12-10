/**
 * Availability schedules and their rules (migration 46).
 *
 * A schedule belongs to one host user: IANA time zone, minimum notice, horizon, buffers, per-day cap. Its rules are weekly
 * windows (several per weekday) and date exceptions (blocked day or range, extra hours on one date, holidays). Permissions:
 * viewers read, a member manages their own schedules, owner and admin manage everyone's. Every statement is scoped by
 * workspace_id and a missing id and another workspace's id give the same 404.
 */
import { randomUUID } from "node:crypto";
import { query, queryOne } from "@plutomis/db";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { BookingError, forbidden, invalid, isoOrNull, marks, notFound, withTransaction, type BookingCtx, type Tx } from "./common.js";
import type { EngineSchedule } from "./slot-engine.js";
import { assertIanaTimeZone } from "./tz.js";

export const isAdminRole = (role: string) => role === "owner" || role === "admin";

export function requireWriter(ctx: BookingCtx) {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot change availability or bookings");
}

/** A member may only act for themselves, owner and admin for any member of the workspace. */
export async function assertCanManageUser(ctx: BookingCtx, hostUserId: string) {
    requireWriter(ctx);
    if (hostUserId === ctx.userId) return;
    if (!isAdminRole(ctx.role)) throw forbidden("You can only manage your own schedule");
    const members = await listWorkspaceMembers(null, ctx.workspaceId);
    if (!members.some((m) => m.user_id === hostUserId)) throw notFound("User");
}

export async function assertWorkspaceMember(workspaceId: string, userId: string): Promise<void> {
    const members = await listWorkspaceMembers(null, workspaceId);
    if (!members.some((m) => m.user_id === userId)) throw notFound("User");
}

const MAX_RULES = 456;

export type ScheduleRow = {
    id: string;
    workspace_id: string;
    user_id: string;
    name: string;
    timezone: string;
    is_default: number;
    min_notice_min: number;
    max_days_ahead: number;
    buffer_before_min: number;
    buffer_after_min: number;
    max_per_day: number | null;
    created_at: unknown;
    updated_at: unknown;
};

type RuleRow = {
    id: string;
    rule_type: "weekly" | "date_block" | "date_open";
    weekday: number | null;
    local_date: unknown;
    start_minute: number;
    end_minute: number;
    label: string | null;
    source: string;
};

/** DATE columns come back as local-midnight Dates from the driver; read them as the calendar date they hold. */
function dateString(v: unknown): string {
    if (v instanceof Date) return `${String(v.getFullYear()).padStart(4, "0")}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
    return String(v).slice(0, 10);
}

function shape(row: ScheduleRow, rules: RuleRow[]) {
    return {
        id: row.id,
        user_id: row.user_id,
        name: row.name,
        timezone: row.timezone,
        is_default: Number(row.is_default) === 1,
        min_notice_min: Number(row.min_notice_min),
        max_days_ahead: Number(row.max_days_ahead),
        buffer_before_min: Number(row.buffer_before_min),
        buffer_after_min: Number(row.buffer_after_min),
        max_per_day: row.max_per_day === null ? null : Number(row.max_per_day),
        weekly: rules
            .filter((r) => r.rule_type === "weekly")
            .map((r) => ({ id: r.id, weekday: Number(r.weekday), start_minute: Number(r.start_minute), end_minute: Number(r.end_minute) })),
        exceptions: rules
            .filter((r) => r.rule_type !== "weekly")
            .map((r) => ({
                id: r.id,
                kind: r.rule_type === "date_block" ? "block" : "open",
                date: dateString(r.local_date),
                start_minute: Number(r.start_minute),
                end_minute: Number(r.end_minute),
                label: r.label,
                source: r.source,
            })),
        created_at: isoOrNull(row.created_at),
        updated_at: isoOrNull(row.updated_at),
    };
}
export type ScheduleOut = ReturnType<typeof shape>;

async function loadRules(workspaceId: string, scheduleIds: string[]): Promise<Map<string, RuleRow[]>> {
    const out = new Map<string, RuleRow[]>();
    if (scheduleIds.length === 0) return out;
    const rows = (await query(
        `SELECT schedule_id, id, rule_type, weekday, local_date, start_minute, end_minute, label, source FROM availability_rules
       WHERE workspace_id = ? AND schedule_id IN (${marks(scheduleIds)}) ORDER BY rule_type, weekday, local_date, start_minute`,
        [workspaceId, ...scheduleIds],
    )) as (RuleRow & { schedule_id: string })[];
    for (const r of rows) {
        if (!out.has(r.schedule_id)) out.set(r.schedule_id, []);
        out.get(r.schedule_id)!.push(r);
    }
    return out;
}

async function scheduleRow(workspaceId: string, id: string): Promise<ScheduleRow> {
    const row = (await queryOne(`SELECT * FROM availability_schedules WHERE workspace_id = ? AND id = ?`, [workspaceId, id])) as ScheduleRow | null;
    if (!row) throw notFound("Schedule");
    return row;
}

export async function listSchedules(ctx: BookingCtx, filter: { user_id?: string } = {}) {
    const params: string[] = [ctx.workspaceId];
    let where = "workspace_id = ?";
    if (filter.user_id) {
        where += " AND user_id = ?";
        params.push(filter.user_id);
    }
    const rows = (await query(`SELECT * FROM availability_schedules WHERE ${where} ORDER BY is_default DESC, created_at LIMIT 200`, params)) as ScheduleRow[];
    const rules = await loadRules(ctx.workspaceId, rows.map((r) => r.id));
    return rows.map((r) => shape(r, rules.get(r.id) ?? []));
}

export async function getSchedule(ctx: BookingCtx, id: string) {
    const row = await scheduleRow(ctx.workspaceId, id);
    const rules = await loadRules(ctx.workspaceId, [id]);
    return shape(row, rules.get(id) ?? []);
}

type WeeklyIn = { weekday: number; start_minute: number; end_minute: number };
type ExceptionIn = { kind: "block" | "open"; date: string; start_minute: number; end_minute: number; label?: string; source?: "user" | "holiday" };

function checkWeekly(weekly: WeeklyIn[]) {
    const perDay = new Map<number, number>();
    for (const w of weekly) perDay.set(w.weekday, (perDay.get(w.weekday) ?? 0) + 1);
    for (const [day, n] of perDay) if (n > 8) throw invalid("weekly", `weekday ${day} has more than 8 windows`);
}

async function insertRules(tx: Tx, workspaceId: string, scheduleId: string, weekly: WeeklyIn[], exceptions: ExceptionIn[]) {
    for (const w of weekly) {
        await tx.query(
            `INSERT INTO availability_rules (id, workspace_id, schedule_id, rule_type, weekday, start_minute, end_minute) VALUES (?, ?, ?, 'weekly', ?, ?, ?)`,
            [randomUUID(), workspaceId, scheduleId, w.weekday, w.start_minute, w.end_minute],
        );
    }
    for (const e of exceptions) {
        await tx.query(
            `INSERT INTO availability_rules (id, workspace_id, schedule_id, rule_type, local_date, start_minute, end_minute, label, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), workspaceId, scheduleId, e.kind === "block" ? "date_block" : "date_open", e.date, e.start_minute, e.end_minute, e.label ?? null, e.source ?? "user"],
        );
    }
}

export type ScheduleInput = {
    user_id?: string;
    name?: string;
    timezone?: string;
    is_default?: boolean;
    min_notice_min?: number;
    max_days_ahead?: number;
    buffer_before_min?: number;
    buffer_after_min?: number;
    max_per_day?: number | null;
    weekly?: WeeklyIn[];
    exceptions?: ExceptionIn[];
};

export async function createSchedule(ctx: BookingCtx, body: ScheduleInput) {
    const hostUserId = body.user_id ?? ctx.userId;
    await assertCanManageUser(ctx, hostUserId);
    const timezone = assertIanaTimeZone(body.timezone);
    checkWeekly(body.weekly ?? []);
    const id = randomUUID();
    await withTransaction(async (tx) => {
        const existing = await tx.query(`SELECT id FROM availability_schedules WHERE workspace_id = ? AND user_id = ? FOR UPDATE`, [ctx.workspaceId, hostUserId]);
        if (existing.length >= 20) throw new BookingError(409, "limit_reached", "A host can have at most 20 schedules");
        const makeDefault = body.is_default === true || existing.length === 0;
        if (makeDefault) await tx.query(`UPDATE availability_schedules SET is_default = 0 WHERE workspace_id = ? AND user_id = ?`, [ctx.workspaceId, hostUserId]);
        await tx.query(
            `INSERT INTO availability_schedules (id, workspace_id, user_id, name, timezone, is_default, min_notice_min, max_days_ahead, buffer_before_min, buffer_after_min, max_per_day)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ctx.workspaceId, hostUserId, body.name ?? "Working hours", timezone, makeDefault ? 1 : 0, body.min_notice_min ?? 240, body.max_days_ahead ?? 30, body.buffer_before_min ?? 0, body.buffer_after_min ?? 0, body.max_per_day ?? null],
        );
        await insertRules(tx, ctx.workspaceId, id, body.weekly ?? [], body.exceptions ?? []);
    });
    return getSchedule(ctx, id);
}

export async function updateSchedule(ctx: BookingCtx, id: string, body: ScheduleInput) {
    const row = await scheduleRow(ctx.workspaceId, id);
    await assertCanManageUser(ctx, row.user_id);
    const timezone = body.timezone === undefined ? row.timezone : assertIanaTimeZone(body.timezone);
    if (body.weekly) checkWeekly(body.weekly);
    await withTransaction(async (tx) => {
        if (body.is_default === true) await tx.query(`UPDATE availability_schedules SET is_default = 0 WHERE workspace_id = ? AND user_id = ?`, [ctx.workspaceId, row.user_id]);
        await tx.query(
            `UPDATE availability_schedules SET name = ?, timezone = ?, is_default = ?, min_notice_min = ?, max_days_ahead = ?, buffer_before_min = ?, buffer_after_min = ?, max_per_day = ?
         WHERE workspace_id = ? AND id = ?`,
            [
                body.name ?? row.name,
                timezone,
                body.is_default === undefined ? row.is_default : body.is_default ? 1 : 0,
                body.min_notice_min ?? row.min_notice_min,
                body.max_days_ahead ?? row.max_days_ahead,
                body.buffer_before_min ?? row.buffer_before_min,
                body.buffer_after_min ?? row.buffer_after_min,
                body.max_per_day === undefined ? row.max_per_day : body.max_per_day,
                ctx.workspaceId,
                id,
            ],
        );
        if (body.weekly) {
            await tx.query(`DELETE FROM availability_rules WHERE workspace_id = ? AND schedule_id = ? AND rule_type = 'weekly'`, [ctx.workspaceId, id]);
            await insertRules(tx, ctx.workspaceId, id, body.weekly, []);
        }
        if (body.exceptions) {
            await tx.query(`DELETE FROM availability_rules WHERE workspace_id = ? AND schedule_id = ? AND rule_type <> 'weekly'`, [ctx.workspaceId, id]);
            await insertRules(tx, ctx.workspaceId, id, [], body.exceptions);
        }
    });
    return getSchedule(ctx, id);
}

export async function deleteSchedule(ctx: BookingCtx, id: string) {
    const row = await scheduleRow(ctx.workspaceId, id);
    await assertCanManageUser(ctx, row.user_id);
    const used = (await queryOne(`SELECT id FROM meeting_types WHERE workspace_id = ? AND schedule_id = ? AND deleted_at IS NULL`, [ctx.workspaceId, id])) as any;
    if (used) throw new BookingError(409, "in_use", "A meeting type uses this schedule");
    await withTransaction(async (tx) => {
        await tx.query(`DELETE FROM availability_rules WHERE workspace_id = ? AND schedule_id = ?`, [ctx.workspaceId, id]);
        await tx.query(`DELETE FROM availability_schedules WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
    });
}

export async function addRule(ctx: BookingCtx, scheduleId: string, rule: any) {
    const row = await scheduleRow(ctx.workspaceId, scheduleId);
    await assertCanManageUser(ctx, row.user_id);
    if (rule.start_minute >= rule.end_minute) throw invalid("end_minute", "start_minute must be before end_minute");
    const count = (await queryOne(`SELECT COUNT(*) AS n FROM availability_rules WHERE workspace_id = ? AND schedule_id = ?`, [ctx.workspaceId, scheduleId])) as any;
    if (Number(count?.n ?? 0) >= MAX_RULES) throw new BookingError(409, "limit_reached", "This schedule has the maximum number of rules");
    await withTransaction(async (tx) => {
        if (rule.rule_type === "weekly") await insertRules(tx, ctx.workspaceId, scheduleId, [{ weekday: rule.weekday, start_minute: rule.start_minute, end_minute: rule.end_minute }], []);
        else await insertRules(tx, ctx.workspaceId, scheduleId, [], [{ kind: rule.rule_type === "date_block" ? "block" : "open", date: rule.date, start_minute: rule.start_minute, end_minute: rule.end_minute, label: rule.label, source: rule.source }]);
    });
    return getSchedule(ctx, scheduleId);
}

export async function deleteRule(ctx: BookingCtx, scheduleId: string, ruleId: string) {
    const row = await scheduleRow(ctx.workspaceId, scheduleId);
    await assertCanManageUser(ctx, row.user_id);
    const rule = await queryOne(`SELECT id FROM availability_rules WHERE workspace_id = ? AND schedule_id = ? AND id = ?`, [ctx.workspaceId, scheduleId, ruleId]);
    if (!rule) throw notFound("Rule");
    await query(`DELETE FROM availability_rules WHERE workspace_id = ? AND schedule_id = ? AND id = ?`, [ctx.workspaceId, scheduleId, ruleId]);
    return getSchedule(ctx, scheduleId);
}

/** The host's schedule for the slot engine: the named one, else the default, else the oldest. Null when the host has none. */
export async function loadHostSchedule(workspaceId: string, hostUserId: string, scheduleId: string | null): Promise<{ row: ScheduleRow; engine: EngineSchedule } | null> {
    const row = (scheduleId
        ? await queryOne(`SELECT * FROM availability_schedules WHERE workspace_id = ? AND id = ? AND user_id = ?`, [workspaceId, scheduleId, hostUserId])
        : await queryOne(`SELECT * FROM availability_schedules WHERE workspace_id = ? AND user_id = ? ORDER BY is_default DESC, created_at LIMIT 1`, [workspaceId, hostUserId])) as ScheduleRow | null;
    if (!row) return null;
    const rules = (await loadRules(workspaceId, [row.id])).get(row.id) ?? [];
    const engine: EngineSchedule = {
        timezone: row.timezone,
        weekly: rules.filter((r) => r.rule_type === "weekly").map((r) => ({ weekday: Number(r.weekday), startMinute: Number(r.start_minute), endMinute: Number(r.end_minute) })),
        dateBlocks: rules.filter((r) => r.rule_type === "date_block").map((r) => ({ date: dateString(r.local_date), startMinute: Number(r.start_minute), endMinute: Number(r.end_minute) })),
        dateOpens: rules.filter((r) => r.rule_type === "date_open").map((r) => ({ date: dateString(r.local_date), startMinute: Number(r.start_minute), endMinute: Number(r.end_minute) })),
        minNoticeMin: Number(row.min_notice_min),
        maxDaysAhead: Number(row.max_days_ahead),
        bufferBeforeMin: Number(row.buffer_before_min),
        bufferAfterMin: Number(row.buffer_after_min),
        maxPerDay: row.max_per_day === null ? null : Number(row.max_per_day),
    };
    return { row, engine };
}
