/**
 * The two backings of `SchedulingPort`: the live one (booking core, real slots, read only) and the sandbox one (a simulated calendar, nothing
 * read from or written to a real calendar). The pipeline cannot tell them apart, which is the point: the sandbox shows exactly what the
 * live path would plan.
 */
import { zoneFromLocation, type DateConstraint } from "../../../lib/bot-dates.js";
import { freshSchedState, slotLabel, type OfferedSlot, type SchedState, type ZoneInfo } from "../../../lib/bot-scheduling.js";
import { SCHEDULING_DEFAULTS, type effectiveValues } from "../../../lib/bot-config.js";
import { matchLeadToSegment } from "../../../lib/business-profile.js";
import { computeSlotsPure, type EngineSchedule } from "../../booking/slot-engine.js";
import { loadMeetingType } from "../../booking/meeting-types.service.js";
import { constraintToWindows } from "../../../lib/bot-dates.js";
import { MS } from "../../booking/tz.js";
import { resolveCapability } from "./capability.js";
import { findActiveBooking, loadSchedulingState } from "./state.service.js";
import { pickDiverse, proposeSlots } from "./tools.js";
import type { BookingBrief, ProposeResult, SchedulingCapability, SchedulingPort } from "./types.js";

type SchedulingValues = { meeting_type_ids: string[]; scheduling: { slots_to_offer: number; reminder_hours: number[] }; profile?: Pick<ReturnType<typeof effectiveValues>["profile"], "segments"> };
type LeadFactsForFit = { occupation?: string | null; headline?: string | null; industry?: string | null; company?: string | null };

/** The id of the ICP segment this lead matches (Business Profile), or null: the meeting type of that segment is offered, the bot default otherwise. */
export function segmentIdOfLead(values: SchedulingValues, lead: LeadFactsForFit & { location?: string | null }): string | null {
    const segs = values.profile?.segments ?? [];
    if (segs.length === 0) return null;
    return matchLeadToSegment(lead, segs).segment_id;
}

export async function loadLivePort(a: { workspaceId: string; lead: { id: string; location?: string | null } & LeadFactsForFit; values: SchedulingValues }): Promise<SchedulingPort> {
    const capability = await resolveCapability(a.workspaceId, a.values.meeting_type_ids, segmentIdOfLead(a.values, a.lead));
    const state = await loadSchedulingState(a.workspaceId, a.lead.id);
    const zone = zoneFromLocation(a.lead.location ?? null);
    const leadZone: ZoneInfo | null = zone ? { tz: zone, source: "profile" } : null;
    const activeBooking = await findActiveBooking(a.workspaceId, a.lead.id);
    return {
        capability, state, leadZone, activeBooking, slotsToOffer: a.values.scheduling.slots_to_offer,
        async proposeSlots(p) {
            if (!capability.meetingType) throw new Error("no meeting type");
            const meetingType = await loadMeetingType(a.workspaceId, capability.meetingType.id);
            return proposeSlots({ workspaceId: a.workspaceId, meetingType, tz: p.tz, constraint: p.constraint, excludeStarts: p.excludeStarts, count: p.count, language: p.language, now: p.now, excludeBookingId: p.excludeBookingId });
        },
    };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// sandbox
// ---------------------------------------------------------------------------------------------------------------------------------

/** the simulated host: Monday to Friday 09:00 to 17:00 in Berlin, half hour slots, four hours notice. Nothing real is read. */
export const SIMULATED_HOST_ZONE = "Europe/Berlin";
const SIM_SCHEDULE: EngineSchedule = {
    timezone: SIMULATED_HOST_ZONE,
    weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })),
    dateBlocks: [], dateOpens: [], minNoticeMin: 240, maxDaysAhead: 60, bufferBeforeMin: 0, bufferAfterMin: 0, maxPerDay: null,
};
const SIM_MEETING = { id: "sandbox-meeting-type", name: "Intro call (simulated)", duration_min: 30, host_user_id: "sandbox-host", location_kind: "meet", link_only_url: null };

export type SandboxSchedulingState = { scheduling: SchedState; sim_booking: BookingBrief | null };
export const freshSandboxScheduling = (): SandboxSchedulingState => ({ scheduling: freshSchedState(), sim_booking: null });

export async function loadSandboxPort(a: {
    workspaceId: string; mode: "simulated" | "workspace"; sandbox: SandboxSchedulingState; values: SchedulingValues; leadLocation?: string | null; lead?: LeadFactsForFit; now: number;
}): Promise<SchedulingPort> {
    const zone = zoneFromLocation(a.leadLocation ?? null);
    const leadZone: ZoneInfo | null = zone ? { tz: zone, source: "profile" } : null;
    const slotsToOffer = a.values.scheduling.slots_to_offer ?? SCHEDULING_DEFAULTS.slots_to_offer;
    if (a.mode === "workspace") {
        const capability = await resolveCapability(a.workspaceId, a.values.meeting_type_ids, segmentIdOfLead(a.values, { ...(a.lead ?? {}), location: a.leadLocation ?? null }));
        return {
            capability, state: a.sandbox.scheduling, leadZone, activeBooking: a.sandbox.sim_booking, slotsToOffer,
            async proposeSlots(p) {
                if (!capability.meetingType) throw new Error("no meeting type");
                const meetingType = await loadMeetingType(a.workspaceId, capability.meetingType.id);
                // read only: the real slot engine, no booking, no hold
                return proposeSlots({ workspaceId: a.workspaceId, meetingType, tz: p.tz, constraint: p.constraint, excludeStarts: p.excludeStarts, count: p.count, language: p.language, now: p.now });
            },
        };
    }
    const capability: SchedulingCapability = { mode: "slots", meetingType: SIM_MEETING, hostZone: SIMULATED_HOST_ZONE, calendar: "connected", link: null, simulated: true };
    return {
        capability, state: a.sandbox.scheduling, leadZone, activeBooking: a.sandbox.sim_booking, slotsToOffer,
        async proposeSlots(p) {
            const started = Date.now();
            const excluded = new Set(p.excludeStarts.map((s) => Date.parse(s)));
            const search = (windows: [number, number][]) => {
                const from = Math.min(...windows.map((w) => w[0]));
                const to = Math.max(...windows.map((w) => w[1]));
                return computeSlotsPure({ now: p.now, from, to, schedule: SIM_SCHEDULE, durationMin: 30, stepMin: 30, busy: [], bookings: [], holds: [], limit: 600 })
                    .filter((s) => !excluded.has(s.start) && windows.some(([x, y]) => s.start >= x && s.start < y));
            };
            let widened = false;
            let windows = p.constraint ? constraintToWindows(p.constraint, p.now, { fallbackDays: 21, maxDays: 60 }) : [];
            let found = windows.length ? search(windows) : [];
            if (found.length === 0) {
                widened = !!p.constraint;
                windows = [[p.now, p.now + 21 * MS.DAY]];
                found = search(windows);
            }
            const picked = pickDiverse(found, p.count, p.tz);
            const slots: OfferedSlot[] = picked.map((s) => ({ starts_at: new Date(s.start).toISOString(), ends_at: new Date(s.end).toISOString(), slot_token: `sim:${s.start}`, label: slotLabel(s.start, p.tz, p.language) }));
            const result: ProposeResult = { mode: "slots", slots, widened, degraded: false };
            return { result, log: { tool: "propose_slots", params: { meeting_type_id: SIM_MEETING.id, simulated: true, timezone: p.tz, count: p.count, excluded: p.excludeStarts.length }, ok: true, result: { slots: slots.map((s) => s.starts_at), widened, simulated: true }, ms: Date.now() - started } };
        },
    };
}
