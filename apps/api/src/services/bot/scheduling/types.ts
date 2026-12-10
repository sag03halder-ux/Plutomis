/**
 * Shared types of the scheduling bot (stage B3/K6). The pipeline (services/bot/pipeline.ts) is pure: it talks to the calendar only through a
 * `SchedulingPort`, which the live path backs with the booking core and the sandbox backs with a simulated calendar that writes nothing.
 */
import type { DateConstraint } from "../../../lib/bot-dates.js";
import type { EmailStatus, OfferedSlot, PlaceholderValues, SchedMessage, SchedState, ZoneInfo } from "../../../lib/bot-scheduling.js";

export const SCHEDULING_TOOLS = ["propose_slots", "book_slot", "reschedule", "cancel", "share_link"] as const;
export type SchedulingToolName = (typeof SCHEDULING_TOOLS)[number];

/** One tool call of a turn, as logged on the turn, shown in the sandbox and kept with the draft. Parameters never hold lead text. */
export type ToolCallLog = { tool: SchedulingToolName; params: Record<string, unknown>; ok: boolean; result: Record<string, unknown>; ms?: number };

export type MeetingTypeBrief = { id: string; name: string; duration_min: number; host_user_id: string | null; location_kind: string; link_only_url: string | null };

export type SchedulingCapability = {
    /** slots: the bot proposes and books; link_only: it can share a link; degraded: a calendar exists but is not usable right now; none: nothing is set up */
    mode: "slots" | "link_only" | "degraded" | "none";
    meetingType: MeetingTypeBrief | null;
    /** the host's schedule zone (IANA) */
    hostZone: string;
    /** connected: Google events and real invites; local: bookings are recorded in Plutomis only */
    calendar: "connected" | "local" | "none";
    link: string | null;
    reason?: string;
    simulated?: boolean;
};

export type ProposeResult =
    | { mode: "slots"; slots: OfferedSlot[]; widened: boolean; degraded: boolean; reason?: string }
    | { mode: "link_only"; url: string };

export type BookingBrief = { id: string; starts_at: string };

export interface SchedulingPort {
    capability: SchedulingCapability;
    state: SchedState;
    leadZone: ZoneInfo | null;
    activeBooking: BookingBrief | null;
    slotsToOffer: number;
    /** the tool: read only, never writes */
    proposeSlots(a: { tz: string; constraint: DateConstraint | null; excludeStarts: string[]; count: number; language: string | null; now: number; excludeBookingId?: string | null }): Promise<{ result: ProposeResult; log: ToolCallLog }>;
}

/** What a scheduling draft carries to the review queue and what an approval carries out on the server. */
export type SchedulingDraftPayload = {
    version: 1;
    /** the message the lead will read is of this kind */
    kind: SchedMessage["kind"];
    variant?: string;
    /** what approving does on the server besides sending: book, reschedule or cancel (never anything the model chose) */
    action: "none" | "book" | "reschedule" | "cancel";
    language: string | null;
    timezone: string;
    email: { status: EmailStatus; address: string | null; hint: boolean };
    /** offered slots (offer drafts) or the one chosen (booking drafts) */
    slots: OfferedSlot[];
    chosen: OfferedSlot | null;
    booking_id: string | null;
    meeting_type_id: string | null;
    /** local-only booking: no confirmed address, no invite */
    invite: boolean;
    /** facts and milestones of the state machine (lib/bot-scheduling.ts) */
    facts: Partial<SchedState>;
    on_send: Partial<SchedState>;
    tool_calls: ToolCallLog[];
    /** the template with placeholders and the values the server filled in, for the audit and the card */
    raw: string;
    values: PlaceholderValues;
    /** reminder and no show drafts */
    booking?: { id: string; starts_at: string; offset_min?: number };
    simulated?: boolean;
};

export type SchedulingOutcome = {
    /** what the plan decided, for the turn log and the sandbox panel */
    step: string;
    reasons: string[];
    phase_before: string;
    phase_after: string;
    email_status: EmailStatus;
    timezone: string | null;
    facts: Partial<SchedState>;
    on_send: Partial<SchedState>;
    payload: SchedulingDraftPayload | null;
};
