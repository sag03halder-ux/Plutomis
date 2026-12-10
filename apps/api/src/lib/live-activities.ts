/**
 * Live Activities (iPhone) and live updates (Android): the pure rules, no database and no network.
 *
 * Spec: docs/LIVE_ACTIVITIES.md. App side: plutomis-app/src/lib/live-activities.ts and modules/plutomis-live-activities (GPLiveAttributes.swift is the contract:
 * ContentState keys, Unix seconds as numbers). Plan: docs/agentic/15-mobile-app.md section 4.9b.
 *
 *  - Five kinds, each switchable per person. "campaign" is off until the person turns it on.
 *  - NAMES AND COUNTS ONLY. A content state carries a headline, a company or step name, a count line, a time and a join link. Never message text, an email
 *    address, a phone number or a transcript line. The limits (headline 40, subtitle 48, detail 90, badge 32) are applied here whatever the caller passed.
 *  - Quiet hours (push_preferences, the person's time zone): a start is dropped, an update goes out without an alert, an end is always sent.
 *  - Every activity ends by itself: stale-date and dismissal-date follow the table in the spec (section 3).
 */
import { isMobilePushEnabled, isValidTimezone, isWithinQuietHours, localMinutes } from "./mobile-push.js";

export const LIVE_KINDS = ["meeting", "plan", "triage", "notes", "campaign"] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];
export type LiveKinds = Record<LiveKind, boolean>;

export const DEFAULT_LIVE_KINDS: Readonly<LiveKinds> = Object.freeze({ meeting: true, plan: true, triage: true, notes: true, campaign: false });

export const LIVE_PHASES = ["upcoming", "live", "running", "done", "needs_you", "failed", "active", "paused", "transcribing", "ready", "ended"] as const;
export type LivePhase = (typeof LIVE_PHASES)[number];

export const LIVE_OPS = ["start", "update", "end"] as const;
export type LiveOp = (typeof LIVE_OPS)[number];

export const LIVE_LIMITS = { headline: 40, subtitle: 48, detail: 90, badge: 32, initials: 3 } as const;
export const APNS_MAX_BYTES = 4096;
/** A job whose event time is older than this is dropped: a late tick is worse than none. */
export const LIVE_MAX_AGE_MS = 2 * 60_000;
export const DEFAULT_BUNDLE_ID = "com.plutomis.app";
export const APNS_ATTRIBUTES_TYPE = "GPLiveAttributes";

/** Master switches. The sender is active only when BOTH are "true"; production does nothing before that. */
export function isLiveActivitiesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isMobilePushEnabled(env) && String(env.LIVE_ACTIVITIES_ENABLED ?? "false").trim().toLowerCase() === "true";
}

export function isLiveKind(v: unknown): v is LiveKind {
    return typeof v === "string" && (LIVE_KINDS as readonly string[]).includes(v);
}

export function normalizeKinds(stored: unknown): LiveKinds {
    let obj: any = stored;
    if (typeof stored === "string") {
        try {
            obj = JSON.parse(stored);
        } catch {
            obj = null;
        }
    }
    const out: LiveKinds = { ...DEFAULT_LIVE_KINDS };
    if (obj && typeof obj === "object" && !Array.isArray(obj)) for (const k of LIVE_KINDS) if (typeof obj[k] === "boolean") out[k] = obj[k];
    return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Content state
// ---------------------------------------------------------------------------------------------------------------------

/** Identical to GPLiveAttributes.ContentState (Swift) and LiveState (app). Times are Unix seconds. */
export type LiveContentState = {
    headline: string;
    subtitle?: string;
    detail?: string;
    badge?: string;
    phase: LivePhase;
    progress?: number;
    count?: number;
    total?: number;
    startsAt?: number;
    endsAt?: number;
    initials?: string;
    joinUrl?: string;
};

/** Defence in depth for "names and counts only": an email address or a phone or card like number never leaves, whatever a producer passed. */
export function scrub(text: string): string {
    return text.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "").replace(/\+?\d[\d\s().-]{5,}\d/g, "");
}

/** The first line, whitespace collapsed, scrubbed, cut to `max` with an ellipsis. Never throws. */
export function clip(text: unknown, max: number): string {
    const line = scrub(String(text ?? "")).split(/\r\n|\r|\n|\u2028|\u2029/).map((l) => l.replace(/\s+/g, " ").trim()).find((l) => l.length > 0) ?? "";
    return line.length <= max ? line : `${line.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const int = (v: unknown): number | undefined => {
    const n = num(v);
    return n === undefined ? undefined : Math.max(0, Math.round(n));
};

/** Whole seconds. Accepts a Date, a millisecond number above 1e11 (taken as milliseconds), or seconds. */
export function toUnixSeconds(v: unknown): number | undefined {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : Math.floor(v.getTime() / 1000);
    const n = num(v);
    if (n === undefined) return undefined;
    return Math.floor(n > 1e11 ? n / 1000 : n);
}

export function isHttpsUrl(v: unknown): v is string {
    if (typeof v !== "string" || v.length > 500) return false;
    try {
        return new URL(v).protocol === "https:";
    } catch {
        return false;
    }
}

/** Initials from a name: "Priya Shah" -> "PS". Never more than the limit; empty when there is no usable name. */
export function initialsOf(name: unknown): string {
    const words = String(name ?? "").trim().split(/\s+/).filter((w) => /\p{L}/u.test(w));
    if (words.length === 0) return "";
    const pick = words.length === 1 ? [words[0]!] : [words[0]!, words[words.length - 1]!];
    return pick.map((w) => (Array.from(w.replace(/^[^\p{L}]+/u, ""))[0] ?? "").toUpperCase()).join("").slice(0, LIVE_LIMITS.initials);
}

/** Applies every limit and drops what is not allowed. Null when the two required keys (headline, phase) are missing. */
export function sanitizeContentState(input: any): LiveContentState | null {
    if (!input || typeof input !== "object") return null;
    const headline = clip(input.headline, LIVE_LIMITS.headline);
    const phase = input.phase;
    if (!headline || !(LIVE_PHASES as readonly string[]).includes(phase)) return null;
    const out: LiveContentState = { headline, phase };
    const subtitle = clip(input.subtitle, LIVE_LIMITS.subtitle);
    if (subtitle) out.subtitle = subtitle;
    const detail = clip(input.detail, LIVE_LIMITS.detail);
    if (detail) out.detail = detail;
    const badge = clip(input.badge, LIVE_LIMITS.badge);
    if (badge) out.badge = badge;
    const progress = num(input.progress);
    if (progress !== undefined) out.progress = Math.min(1, Math.max(0, Math.round(progress * 1000) / 1000));
    const count = int(input.count);
    if (count !== undefined) out.count = count;
    const total = int(input.total);
    if (total !== undefined) out.total = total;
    const startsAt = toUnixSeconds(input.startsAt);
    if (startsAt !== undefined) out.startsAt = startsAt;
    const endsAt = toUnixSeconds(input.endsAt);
    if (endsAt !== undefined) out.endsAt = endsAt;
    const initials = clip(input.initials, LIVE_LIMITS.initials);
    if (initials) out.initials = initials;
    if (isHttpsUrl(input.joinUrl)) out.joinUrl = input.joinUrl;
    return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Events: what the hooks hand to the queue
// ---------------------------------------------------------------------------------------------------------------------

export type LiveAlert = { title: string; body: string };

export type LiveEvent = {
    userId: string;
    workspaceId?: string | null;
    kind: LiveKind;
    /** booking id, plan id, note id, campaign id */
    entityId: string;
    op: LiveOp;
    /** The person, plan or campaign name (static attribute of the activity). */
    title: string;
    state: LiveContentState;
    /** Shown on the phone as a banner (start needs one on iOS). Dropped from an update inside quiet hours. */
    alert?: LiveAlert;
    /** end: seconds the final state stays on the screen. 0 or missing = the kind's default. "immediate" = 0 on purpose (use dismissImmediately). */
    dismissAfterSec?: number;
    dismissImmediately?: boolean;
    /** An update that becomes a start on a device that has no running activity of this kind yet (campaign day). Needs an alert on iPhone. */
    startIfMissing?: boolean;
    /** When the change happened (ms). APNs ignores an older timestamp than the last applied one. */
    at: number;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isSafeId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

/** Path inside the app, per the table of the spec. */
export function deepLinkPath(kind: LiveKind, entityId: string): string {
    switch (kind) {
        case "meeting":
            return `/calendar/${entityId}`;
        case "plan":
            return `/copilot?plan=${entityId}`;
        case "triage":
            return "/inbox";
        case "notes":
            return `/meeting-notes/${entityId}`;
        case "campaign":
            return `/campaigns/${entityId}`;
    }
}
export const deepLinkUrl = (kind: LiveKind, entityId: string) => `plutomis://${deepLinkPath(kind, entityId).replace(/^\//, "")}`;

/** Cleans an event the way the worker will use it. Null when it cannot be sent at all. */
export function normalizeEvent(ev: any, now = Date.now()): LiveEvent | null {
    if (!ev || typeof ev !== "object" || !ev.userId || !isLiveKind(ev.kind) || !(LIVE_OPS as readonly string[]).includes(ev.op)) return null;
    const entityId = ev.kind === "triage" ? "session" : ev.entityId;
    if (!isSafeId(entityId)) return null;
    const state = sanitizeContentState(ev.state);
    if (!state) return null;
    const alert = ev.alert && typeof ev.alert === "object" ? { title: clip(ev.alert.title, 60), body: clip(ev.alert.body, 90) } : undefined;
    return {
        userId: String(ev.userId),
        workspaceId: ev.workspaceId ? String(ev.workspaceId) : null,
        kind: ev.kind,
        entityId,
        op: ev.op,
        title: clip(ev.title, LIVE_LIMITS.subtitle) || state.headline,
        state,
        ...(alert && (alert.title || alert.body) ? { alert } : {}),
        ...(typeof ev.dismissAfterSec === "number" && ev.dismissAfterSec >= 0 ? { dismissAfterSec: Math.floor(ev.dismissAfterSec) } : {}),
        ...(ev.dismissImmediately ? { dismissImmediately: true } : {}),
        ...(ev.startIfMissing ? { startIfMissing: true } : {}),
        at: typeof ev.at === "number" && Number.isFinite(ev.at) ? ev.at : now,
    };
}

/** What quiet hours do (spec section 1): a start is dropped, an update loses its alert, an end always goes out. null = drop. */
export function applyQuietHours(ev: LiveEvent, quiet: boolean): LiveEvent | null {
    if (!quiet) return ev;
    if (ev.op === "start") return null;
    if (ev.op === "update") {
        const { alert: _alert, ...rest } = ev;
        return rest;
    }
    // an end is always sent, but it does not make a sound inside quiet hours
    const { alert: _alert, ...rest } = ev;
    return rest;
}

export const inQuietHours = (at: Date, q: { start?: string | null; end?: string | null; timezone?: string | null }) => isWithinQuietHours(at, q);

// ---------------------------------------------------------------------------------------------------------------------
// Stale and dismissal dates (spec section 3)
// ---------------------------------------------------------------------------------------------------------------------

/** Unix seconds after which the Lock Screen shows "Out of date" when the server stopped sending. */
export function staleDateFor(ev: LiveEvent, nowSec: number): number | undefined {
    const s = ev.state;
    switch (ev.kind) {
        case "meeting":
            return s.endsAt ?? (s.startsAt ? s.startsAt + 3600 : nowSec + 3600);
        case "plan":
            return nowSec + 10 * 60;
        case "notes":
            return nowSec + 15 * 60;
        case "triage":
            return nowSec + 30 * 60;
        case "campaign":
            return s.endsAt ?? nowSec + 3600;
    }
}

/** Seconds the final state of an ended activity stays on the Lock Screen. */
export function dismissAfterFor(ev: LiveEvent): number {
    if (ev.dismissImmediately) return 0;
    if (typeof ev.dismissAfterSec === "number" && ev.dismissAfterSec > 0) return ev.dismissAfterSec;
    switch (ev.kind) {
        case "meeting":
            return 60;
        case "plan":
            return ev.state.phase === "needs_you" ? 30 * 60 : 10 * 60;
        case "notes":
            return ev.state.phase === "needs_you" ? 30 * 60 : 60 * 60;
        case "triage":
            return 60;
        case "campaign":
            return 5 * 60;
    }
}

/** Relevance on the wire: 40 to 100 (higher wins the Dynamic Island). */
export function relevanceFor(ev: LiveEvent): number {
    switch (ev.state.phase) {
        case "live":
        case "needs_you":
        case "ready":
        case "done":
            return 100;
        case "upcoming":
        case "running":
        case "transcribing":
            return 80;
        default:
            return 50;
    }
}

/** Priority 10 for a change the person is waiting for (plan finished, meeting started, notes ready, needs you); 5 for everything else. */
export function apnsPriorityFor(ev: LiveEvent): 5 | 10 {
    if (ev.op === "update" && ["live", "done", "needs_you", "ready", "failed"].includes(ev.state.phase)) return 10;
    if (ev.op === "start" && ev.alert) return 10;
    return 5;
}

// ---------------------------------------------------------------------------------------------------------------------
// APNs payloads (iPhone)
// ---------------------------------------------------------------------------------------------------------------------

export type ApnsRequest = { headers: Record<string, string>; body: any };

export function apnsTopic(bundleId: string): string {
    return `${bundleId}.push-type.liveactivity`;
}

const byteLength = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");

/** Shrinks a state until the whole body fits in 4 KB: detail, then subtitle, then join link. Returns null when even the bare state does not fit. */
function fitState(make: (s: LiveContentState) => any, state: LiveContentState): { body: any; state: LiveContentState } | null {
    let s: LiveContentState = { ...state };
    for (const drop of [null, "detail", "subtitle", "joinUrl", "badge"] as const) {
        if (drop) {
            const { [drop]: _x, ...rest } = s;
            s = rest as LiveContentState;
        }
        const body = make(s);
        if (byteLength(body) <= APNS_MAX_BYTES) return { body, state: s };
    }
    return null;
}

/** The exact headers and body of one APNs request for the event, or null when it does not fit in 4 KB. `alert` is only included when the event has one. */
export function buildApnsRequest(ev: LiveEvent, o: { bundleId?: string; nowSec?: number } = {}): ApnsRequest | null {
    const nowSec = o.nowSec ?? Math.floor(Date.now() / 1000);
    const timestamp = Math.floor(ev.at / 1000);
    const stale = staleDateFor(ev, nowSec);
    const make = (state: LiveContentState) => {
        const aps: Record<string, unknown> = { timestamp, event: ev.op, "content-state": state };
        if (ev.op === "start") {
            aps["attributes-type"] = APNS_ATTRIBUTES_TYPE;
            aps.attributes = { kind: ev.kind, entityId: ev.entityId, title: ev.title, deepLink: deepLinkUrl(ev.kind, ev.entityId) };
        }
        if (ev.op !== "end" && stale !== undefined) aps["stale-date"] = stale;
        if (ev.op !== "end") aps["relevance-score"] = relevanceFor(ev);
        if (ev.op === "end") aps["dismissal-date"] = nowSec + dismissAfterFor(ev);
        if (ev.alert) aps.alert = { title: ev.alert.title, body: ev.alert.body, sound: "default" };
        return { aps };
    };
    const fitted = fitState(make, ev.state);
    if (!fitted) return null;
    const headers: Record<string, string> = {
        "apns-push-type": "liveactivity",
        "apns-topic": apnsTopic(o.bundleId || DEFAULT_BUNDLE_ID),
        "apns-priority": String(apnsPriorityFor(ev)),
        // a countdown tick is not worth storing; a start or an end is kept for a few minutes
        "apns-expiration": ev.op === "update" ? "0" : String(nowSec + 5 * 60),
    };
    return { headers, body: fitted.body };
}

// ---------------------------------------------------------------------------------------------------------------------
// FCM data messages (Android)
// ---------------------------------------------------------------------------------------------------------------------

export type FcmMessage = {
    message: {
        token: string;
        android: { priority: "HIGH"; ttl: string };
        data: Record<string, string>;
    };
};

/** Data only (no `notification` block: the app wakes and draws the ongoing notification itself). All values are strings; `state` is the content state as JSON. */
export function buildFcmMessage(token: string, ev: LiveEvent): FcmMessage {
    const data: Record<string, string> = {
        gp_live: "1",
        op: ev.op,
        kind: ev.kind,
        entity_id: ev.entityId,
        title: ev.title,
        deep_link: deepLinkUrl(ev.kind, ev.entityId),
        state: JSON.stringify(ev.state),
    };
    if (ev.op === "end") data.dismiss = ev.dismissImmediately ? "immediate" : String(dismissAfterFor(ev));
    return { message: { token, android: { priority: "HIGH", ttl: "300s" }, data } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Builders per kind: what each hook source turns into (names and counts only)
// ---------------------------------------------------------------------------------------------------------------------

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function meetingState(a: { phase: "upcoming" | "live" | "ended"; startsAtMs: number; endsAtMs: number; name?: string | null; company?: string | null; joinUrl?: string | null; brief?: string | null; recording?: boolean; nowMs: number }): LiveContentState {
    const minutes = Math.max(1, Math.round((a.startsAtMs - a.nowMs) / 60_000));
    const headline = a.phase === "upcoming" ? `${minutes} min` : a.phase === "live" ? "In call" : "Meeting over";
    return sanitizeContentState({
        headline,
        phase: a.phase,
        subtitle: a.company || undefined,
        detail: a.phase === "ended" ? undefined : a.brief || undefined,
        badge: a.phase === "live" && a.recording ? "Notes recording" : undefined,
        startsAt: a.startsAtMs,
        endsAt: a.endsAtMs,
        initials: initialsOf(a.name) || undefined,
        joinUrl: a.joinUrl || undefined,
    })!;
}

export function planState(a: { status: "running" | "done" | "needs_you"; done: number; total: number; stepTitle?: string | null; company?: string | null }): LiveContentState {
    const total = Math.max(0, a.total);
    const done = Math.min(Math.max(0, a.done), total);
    if (a.status === "done") return sanitizeContentState({ headline: "Plan done", phase: "done", count: done, total, progress: 1, subtitle: a.company || undefined })!;
    if (a.status === "needs_you") return sanitizeContentState({ headline: "Needs you", phase: "needs_you", count: done, total, progress: total ? done / total : 0, badge: "Needs you", subtitle: a.company || undefined })!;
    return sanitizeContentState({ headline: `Creating ${Math.min(done + 1, Math.max(total, 1))} of ${total}`, phase: "running", count: done, total, progress: total ? done / total : 0, detail: a.stepTitle || undefined, subtitle: a.company || undefined })!;
}

export function notesState(a: { phase: "transcribing" | "ready" | "needs_you"; actions?: number; name?: string | null }): LiveContentState {
    if (a.phase === "transcribing") return sanitizeContentState({ headline: "Transcribing", phase: "transcribing", subtitle: a.name || undefined })!;
    if (a.phase === "needs_you") return sanitizeContentState({ headline: "Notes need you", phase: "needs_you", badge: "Needs you", subtitle: a.name || undefined })!;
    const n = Math.max(0, a.actions ?? 0);
    return sanitizeContentState({ headline: "Notes ready", phase: "ready", count: n, detail: n > 0 ? `${plural(n, "action", "actions")} to approve` : undefined, subtitle: a.name || undefined })!;
}

export function campaignState(a: { sent: number; limit?: number | null; replies: number; name?: string | null; endsAtMs?: number }): LiveContentState {
    const limit = a.limit && a.limit > 0 ? a.limit : null;
    const sent = Math.max(0, a.sent);
    return sanitizeContentState({
        headline: limit ? `Invites ${sent} of ${limit}` : `Invites ${sent}`,
        phase: "active",
        detail: `Replies ${Math.max(0, a.replies)}`,
        count: sent,
        total: limit ?? undefined,
        progress: limit ? Math.min(1, sent / limit) : undefined,
        subtitle: a.name || undefined,
        endsAt: a.endsAtMs,
    })!;
}

/** End of the person's working day (18:00 local) in milliseconds, for the campaign activity's endsAt. An unknown zone counts as UTC. */
export function localDayEndMs(now: number, timezone?: string | null): number {
    const zone = isValidTimezone(timezone) ? timezone : "UTC";
    const left = 18 * 60 - localMinutes(new Date(now), zone);
    return now + (left > 0 ? left : 60) * 60_000;
}
