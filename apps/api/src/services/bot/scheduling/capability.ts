/**
 * What the bot may do about meetings in this workspace and campaign: which meeting type it proposes, whether slots can be computed, and
 * whether a real calendar is behind it. The default meeting type is the one flagged `is_bot_default` (inside the campaign's own list when it
 * has one). A link-only type is the interim mode: the bot shares the link. No type, or a type whose host has no schedule, means `none` and
 * the old scheduling_no_link handoff stays in force.
 */
import { query } from "@plutomis/db";
import { loadHostSchedule } from "../../booking/schedules.service.js";
import { resolveHostCalendar } from "../../booking/connection.js";
import { parseSegmentIds, type MeetingTypeRow } from "../../booking/meeting-types.service.js";
import type { MeetingTypeBrief, SchedulingCapability } from "./types.js";

const brief = (r: MeetingTypeRow): MeetingTypeBrief => ({
    id: r.id, name: r.name, duration_min: Number(r.duration_min), host_user_id: r.host_user_id, location_kind: r.location_kind, link_only_url: r.link_only_url,
});

/**
 * The meeting type the bot proposes. With the lead's matched ICP segment (Business Profile) the type made for that segment comes first (inside the allowed ids
 * when a list is given, else among all active types); with no segment, no match or a segment without a type of its own it is the bot default inside the allowed
 * ids, else (campaign list given) the first usable one.
 */
export async function pickBotMeetingType(workspaceId: string, allowedIds: string[], segmentId: string | null = null): Promise<MeetingTypeRow | null> {
    const ids = allowedIds.filter(Boolean).slice(0, 20);
    if (segmentId) {
        const candidates = (await query(
            `SELECT * FROM meeting_types WHERE workspace_id = ? AND is_active = 1 AND deleted_at IS NULL ${ids.length ? `AND id IN (${ids.map(() => "?").join(",")})` : ""}
              ORDER BY is_bot_default DESC, (link_only_url IS NULL) DESC, created_at ASC LIMIT 100`,
            ids.length ? [workspaceId, ...ids] : [workspaceId],
        )) as MeetingTypeRow[];
        const forSegment = candidates.find((r) => parseSegmentIds(r.segment_ids).includes(segmentId));
        if (forSegment) return forSegment;
    }
    const rows = (await query(
        `SELECT * FROM meeting_types WHERE workspace_id = ? AND is_active = 1 AND deleted_at IS NULL ${ids.length ? `AND id IN (${ids.map(() => "?").join(",")})` : "AND is_bot_default = 1"}
          ORDER BY is_bot_default DESC, (link_only_url IS NULL) DESC, created_at ASC LIMIT 5`,
        ids.length ? [workspaceId, ...ids] : [workspaceId],
    )) as MeetingTypeRow[];
    return rows[0] ?? null;
}

export async function resolveCapability(workspaceId: string, allowedMeetingTypeIds: string[], segmentId: string | null = null): Promise<SchedulingCapability> {
    const mt = await pickBotMeetingType(workspaceId, allowedMeetingTypeIds, segmentId);
    if (!mt) return { mode: "none", meetingType: null, hostZone: "UTC", calendar: "none", link: null, reason: "no_meeting_type" };
    if (mt.link_only_url && /^https?:\/\//i.test(mt.link_only_url.trim())) {
        return { mode: "link_only", meetingType: brief(mt), hostZone: "UTC", calendar: "none", link: mt.link_only_url.trim() };
    }
    if (!mt.host_user_id) return { mode: "none", meetingType: brief(mt), hostZone: "UTC", calendar: "none", link: null, reason: "no_host" };
    const schedule = await loadHostSchedule(workspaceId, mt.host_user_id, mt.schedule_id);
    if (!schedule) return { mode: "none", meetingType: brief(mt), hostZone: "UTC", calendar: "none", link: null, reason: "no_schedule" };
    const hostZone = schedule.row.timezone;
    const cal = await resolveHostCalendar(workspaceId, mt.host_user_id);
    if (cal && cal.status !== "active") return { mode: "degraded", meetingType: brief(mt), hostZone, calendar: "connected", link: null, reason: "calendar_not_active" };
    return { mode: "slots", meetingType: brief(mt), hostZone, calendar: cal ? "connected" : "local", link: null };
}
