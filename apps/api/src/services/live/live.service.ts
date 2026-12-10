/**
 * Live Activities: the hook the rest of the API calls, and the queue job that does the work (spec: docs/LIVE_ACTIVITIES.md, section 6).
 *
 *   liveEvent(...)   enqueues one event on the "live-activity" queue and returns. Synchronous, never throws, never waits for Redis, APNs, FCM or the database.
 *                    Does nothing at all unless MOBILE_PUSH_ENABLED=true AND LIVE_ACTIVITIES_ENABLED=true.
 *   processLiveEvent the worker: the person can still open the workspace, the kind's switch is on, quiet hours (a start is dropped, an update loses its alert,
 *                    an end always goes out), then one send per device token: APNs for iPhones, FCM for Android.
 *
 * Coalescing: an update older than one already applied for the same (person, kind, entity) is dropped, and an event older than 2 minutes is dropped
 * (an end is exempt: it must always arrive). Failed sends are not retried: the next change carries the full state anyway.
 */
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import {
    applyQuietHours, inQuietHours, isLiveActivitiesEnabled, LIVE_MAX_AGE_MS, normalizeEvent, type LiveEvent, type LiveKinds,
} from "../../lib/live-activities.js";
import { getPreferences } from "../push/preferences.service.js";
import { sendApnsLiveActivity, type ApnsDeps } from "./apns.service.js";
import { sendFcmLiveUpdate, type FcmDeps } from "./fcm.service.js";
import { getLiveKinds, listActiveLiveTokens, revokeLiveTokens, type LiveTokenType } from "./tokens.service.js";

export const LIVE_QUEUE = "live-activity";
export const LIVE_SEND_JOB = "live-activity:send";
export const LIVE_CAMPAIGN_JOB = "live-activity:campaign-tick";
export const LIVE_MEETING_JOB = "live-activity:meeting-phase";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };
export type LiveEnqueue = (name: string, data: any, o?: { delayMs?: number; jobId?: string }) => Promise<unknown> | unknown;

let enqueueFn: LiveEnqueue | null = null;
/** server.ts installs the function that adds a job to the queue. Services never import BullMQ. With no queue installed (tests, workers off) events are dropped. */
export function installLiveQueue(fn: LiveEnqueue | null) {
    enqueueFn = fn;
}

/** Hands any live job (an event, a campaign tick, a meeting phase) to the queue. Never throws. Returns whether a job was handed over. */
export function enqueueLiveJob(name: string, data: any, o: { delayMs?: number; jobId?: string } = {}, log?: Log, env: NodeJS.ProcessEnv = process.env): boolean {
    try {
        if (!isLiveActivitiesEnabled(env) || !enqueueFn) return false;
        const done = enqueueFn(name, data, o);
        if (done && typeof (done as any).catch === "function") (done as Promise<unknown>).catch((err: any) => log?.warn?.({ err: err?.message }, "[LIVE] could not enqueue"));
        return true;
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[LIVE] could not enqueue");
        return false;
    }
}

/** The hook: one live event (start, update or end). The content state is cleaned here, so nothing but names and counts ever reaches Redis. */
export function liveEvent(ev: Omit<LiveEvent, "at"> & { at?: number }, log?: Log, o: { delayMs?: number; jobId?: string; env?: NodeJS.ProcessEnv } = {}): boolean {
    try {
        const env = o.env ?? process.env;
        if (!isLiveActivitiesEnabled(env) || !enqueueFn) return false;
        const event = normalizeEvent(ev);
        if (!event) return false;
        return enqueueLiveJob(LIVE_SEND_JOB, { event }, { delayMs: o.delayMs, jobId: o.jobId }, log, env);
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[LIVE] could not enqueue");
        return false;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Which tokens get which event
// ---------------------------------------------------------------------------------------------------------------------

export type ActiveToken = { token: string; platform: "ios" | "android"; type: LiveTokenType; kind: string | null; entityId: string | null };
export type Delivery = { token: string; platform: "ios" | "android"; type: LiveTokenType; event: LiveEvent; endsActivity: boolean };

/**
 * iPhone: a start goes to the push to start token; an update or end goes to the update token of THAT activity (kind and entity). Android: every message goes to the FCM token.
 * `startIfMissing` (campaign day): an update turns into a start where the device has no running activity of that kind yet.
 */
export function planDeliveries(ev: LiveEvent, tokens: ActiveToken[], quiet: boolean): Delivery[] {
    const out: Delivery[] = [];
    const as = (e: LiveEvent, t: ActiveToken, endsActivity = false) => {
        const effective = applyQuietHours(e, quiet);
        if (effective) out.push({ token: t.token, platform: t.platform, type: t.type, event: effective, endsActivity });
    };
    const updateTokens = tokens.filter((t) => t.platform === "ios" && t.type === "update" && t.kind === ev.kind && (ev.kind === "triage" || t.entityId === ev.entityId));
    if (ev.op === "start" || (ev.op === "update" && ev.startIfMissing && updateTokens.length === 0)) {
        const start: LiveEvent = { ...ev, op: "start" };
        // iOS needs an alert to start an activity; without one there is nothing to start with
        if (start.alert) for (const t of tokens) if (t.platform === "ios" && t.type === "push_to_start") as(start, t);
        for (const t of tokens) if (t.platform === "android" && t.type === "fcm") as(start, t);
        return out;
    }
    for (const t of updateTokens) as(ev, t, ev.op === "end");
    for (const t of tokens) if (t.platform === "android" && t.type === "fcm") as(ev, t);
    return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------------------------------------------------

const lastApplied = new Map<string, number>();
export function resetLiveCoalescing() {
    lastApplied.clear();
}
const MAX_KEYS = 5000;

export type LiveResult =
    | { skipped: "disabled" | "invalid" | "stale" | "superseded" | "not_a_member" | "kind_off" | "no_devices" | "quiet_hours" }
    | { skipped?: undefined; sent: number; failed: number; revoked: number; dropped: number };

export type LiveDeps = ApnsDeps & Omit<FcmDeps, "log" | "env" | "now"> & { now?: number; revoke?: (tokens: string[]) => Promise<number> };

export async function processLiveEvent(raw: unknown, deps: LiveDeps = {}): Promise<LiveResult> {
    const env = deps.env ?? process.env;
    if (!isLiveActivitiesEnabled(env)) return { skipped: "disabled" };
    const now = deps.now ?? Date.now();
    const ev = normalizeEvent(raw, now);
    if (!ev) return { skipped: "invalid" };
    // an end is never dropped for age: a dead countdown on the Lock Screen is worse than a late end
    if (ev.op !== "end" && now - ev.at > LIVE_MAX_AGE_MS) return { skipped: "stale" };
    const key = `${ev.userId}|${ev.kind}|${ev.entityId}`;
    if (ev.op !== "end" && (lastApplied.get(key) ?? 0) > ev.at) return { skipped: "superseded" };
    if (ev.workspaceId && !(await resolveWorkspaceAccess(ev.userId, ev.workspaceId, deps.log as any))) return { skipped: "not_a_member" };
    const kinds: LiveKinds = await getLiveKinds(ev.userId);
    if (!kinds[ev.kind] && ev.op !== "end") return { skipped: "kind_off" };
    const prefs = await getPreferences(ev.userId);
    const quiet = inQuietHours(new Date(now), { start: prefs.quiet_hours_start, end: prefs.quiet_hours_end, timezone: prefs.timezone });
    const tokens = await listActiveLiveTokens(ev.userId);
    const deliveries = planDeliveries(ev, tokens, quiet);
    if (deliveries.length === 0) return { skipped: tokens.length === 0 ? "no_devices" : quiet && ev.op === "start" ? "quiet_hours" : "no_devices" };

    if (lastApplied.size > MAX_KEYS) lastApplied.clear();
    lastApplied.set(key, ev.at);

    let sent = 0;
    let failed = 0;
    let dropped = 0;
    const dead: string[] = [];
    for (const d of deliveries) {
        const r = d.platform === "ios" ? await sendApnsLiveActivity(d.token, d.event, { ...deps, now }) : await sendFcmLiveUpdate(d.token, d.event, { ...deps, now });
        if (r.status === "sent") sent++;
        else if (r.status === "revoke") dead.push(d.token);
        else if (r.status === "dropped") dropped++;
        else failed++;
        // an update token is dead once its activity ended
        if (d.endsActivity && d.platform === "ios") dead.push(d.token);
    }
    let revoked = 0;
    if (dead.length > 0) {
        try {
            revoked = await (deps.revoke ?? revokeLiveTokens)(dead);
        } catch (err: any) {
            deps.log?.error?.({ err: err?.message }, "[LIVE] could not revoke tokens");
        }
    }
    deps.log?.info?.({ kind: ev.kind, op: ev.op, sent, failed, dropped, revoked }, "[LIVE] sent");
    return { sent, failed, revoked, dropped };
}
