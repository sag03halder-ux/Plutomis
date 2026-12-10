/**
 * Mobile push: the entry points the rest of the API calls, and the queue job that does the work.
 *
 * Hooks (one line each, see docs/MOBILE_BACKEND.md):
 *   pushForNotification(...)  inside notify() (services/notify.service.ts): every notification the app already creates is mapped to a push category
 *                             by its type (lib/mobile-push.ts NOTIFICATION_TYPE_CATEGORY): email replies, bot drafts waiting, bookings made, moved or
 *                             cancelled, "needs you" alerts, the briefing.
 *   pushLeadReply(...)        in the LinkedIn chat webhook (services/chat-webhook.service.ts), which does not go through notify().
 *   pushEvent(...)            the meeting reminder sweep (services/push/reminders.service.ts, cron:mobile-push-reminders).
 *
 * These only ENQUEUE a job on the "mobile-push" queue and return: nothing here waits for Expo, a database or Redis, and nothing throws into the request that
 * triggered the push. With MOBILE_PUSH_ENABLED unset or false they do nothing at all. The worker (runMobilePushJob) then applies the person's category
 * switches and quiet hours, finds their devices, and sends.
 */
import {
    buildExpoMessage, categoryForNotificationType, deepLinkFor, firstLine, groupKeyFor, inboxPath, isExpoPushToken, isMobilePushEnabled, isWithinQuietHours, clipTitle,
    type PushCategory, type PushEvent,
} from "../../lib/mobile-push.js";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import { listActiveDevices } from "./devices.service.js";
import { getPreferences } from "./preferences.service.js";
import { checkReceipts, sendMessages, type SendDeps } from "./sender.service.js";

export const MOBILE_PUSH_QUEUE = "mobile-push";
export const MOBILE_PUSH_SEND_JOB = "mobile-push:send";
export const MOBILE_PUSH_RECEIPTS_JOB = "mobile-push:receipts";
/** Expo recommends waiting about 15 minutes before asking for receipts. */
export const RECEIPTS_DELAY_MS = 15 * 60 * 1000;

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void; debug?: (...a: any[]) => void };
type Enqueue = (name: string, data: any, o?: { delayMs?: number }) => Promise<unknown> | unknown;

let enqueueFn: Enqueue | null = null;
/** server.ts installs the function that adds a job to the queue. Services never import BullMQ. With no queue installed (tests, workers off) pushes are dropped. */
export function installMobilePushQueue(fn: Enqueue | null) {
    enqueueFn = fn;
}

// ---------------------------------------------------------------------------------------------------------------------
// Hooks: enqueue and return
// ---------------------------------------------------------------------------------------------------------------------

/** Enqueues one push event. Synchronous, never throws, does nothing when MOBILE_PUSH_ENABLED is not true. Returns whether a job was handed to the queue. */
export function pushEvent(ev: PushEvent, log?: Log, env: NodeJS.ProcessEnv = process.env): boolean {
    try {
        if (!isMobilePushEnabled(env) || !enqueueFn || !ev?.userId) return false;
        // the full message never goes into Redis: it is cut to its first line before the job is created
        const event: PushEvent = { ...ev, title: clipTitle(ev.title), body: firstLine(ev.body) };
        if (!event.title && !event.body) return false;
        const done = enqueueFn(MOBILE_PUSH_SEND_JOB, { event });
        if (done && typeof (done as any).catch === "function") (done as Promise<unknown>).catch((err: any) => log?.warn?.({ err: err?.message }, "[MOBILE_PUSH] could not enqueue"));
        return true;
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[MOBILE_PUSH] could not enqueue");
        return false;
    }
}

export type NotificationLike = {
    workspace_id: string;
    user_id: string;
    type: string;
    title: string;
    body: string;
    entity_type?: string | null;
    entity_id?: string | null;
};

/** The hook inside notify(): a notification of a type that has a push category becomes a push event. */
export function pushForNotification(n: NotificationLike, log?: Log, env?: NodeJS.ProcessEnv): boolean {
    const category = categoryForNotificationType(n?.type);
    if (!category) return false;
    const entity = { type: n.entity_type, id: n.entity_id };
    return pushEvent(
        { userId: n.user_id, workspaceId: n.workspace_id, category, title: n.title, body: n.body, path: deepLinkFor(category, entity), groupKey: groupKeyFor(category, entity) },
        log,
        env,
    );
}

/** The hook for a LinkedIn reply (the chat webhook): the lead's conversation is the lead's id in the inbox. */
export function pushLeadReply(a: { workspaceId: string; userId: string | null | undefined; leadId: string; leadName?: string | null; text: string }, log?: Log, env?: NodeJS.ProcessEnv): boolean {
    if (!a.userId) return false;
    return pushEvent(
        { userId: a.userId, workspaceId: a.workspaceId, category: "reply_received", title: `${a.leadName || "A lead"} replied`, body: a.text || "Sent you a message", path: inboxPath(a.leadId), groupKey: `conv:${a.leadId}` },
        log,
        env,
    );
}

// ---------------------------------------------------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------------------------------------------------

export type ProcessDeps = SendDeps & { now?: Date; enqueueReceipts?: (entries: { id: string; token: string }[]) => Promise<unknown> | unknown };
export type ProcessResult =
    | { skipped: "disabled" | "not_a_member" | "category_off" | "quiet_hours" | "no_devices" }
    | { skipped?: undefined; sent: number; failed: number; revoked: number };

/** Applies the person's switches and quiet hours, then sends to every active device. */
export async function processPushEvent(ev: PushEvent, deps: ProcessDeps = {}): Promise<ProcessResult> {
    const env = deps.env ?? process.env;
    if (!isMobilePushEnabled(env)) return { skipped: "disabled" };
    // a push about a workspace goes only to somebody who can open it (the LinkedIn reply hook names the campaign's owner, who may have left)
    if (ev.workspaceId && !(await resolveWorkspaceAccess(ev.userId, ev.workspaceId, deps.log))) return { skipped: "not_a_member" };
    const prefs = await getPreferences(ev.userId);
    if (!prefs.categories[ev.category as PushCategory]) return { skipped: "category_off" };
    if (isWithinQuietHours(deps.now ?? new Date(), { start: prefs.quiet_hours_start, end: prefs.quiet_hours_end, timezone: prefs.timezone })) return { skipped: "quiet_hours" };
    const devices = (await listActiveDevices(ev.userId)).filter((d) => isExpoPushToken(d.token));
    if (devices.length === 0) return { skipped: "no_devices" };
    const result = await sendMessages(devices.map((d) => buildExpoMessage(d.token, ev)), deps);
    if (result.tickets.length > 0 && deps.enqueueReceipts) {
        try {
            await deps.enqueueReceipts(result.tickets);
        } catch (err: any) {
            deps.log?.warn?.({ err: err?.message }, "[MOBILE_PUSH] could not schedule the receipts check");
        }
    }
    deps.log?.info?.({ category: ev.category, sent: result.sent, failed: result.failed, revoked: result.revoked }, "[MOBILE_PUSH] sent");
    return { sent: result.sent, failed: result.failed, revoked: result.revoked };
}

/** Worker entry for the "mobile-push" queue. Failures only log: a push is never worth failing or retrying a job for. */
export async function runMobilePushJob(job: { name: string; data: any }, log?: Log, deps: ProcessDeps = {}) {
    try {
        if (job.name === MOBILE_PUSH_SEND_JOB && job.data?.event) {
            const enqueueReceipts = deps.enqueueReceipts ?? (enqueueFn ? (entries: { id: string; token: string }[]) => enqueueFn!(MOBILE_PUSH_RECEIPTS_JOB, { entries }, { delayMs: RECEIPTS_DELAY_MS }) : undefined);
            return await processPushEvent(job.data.event as PushEvent, { log, ...deps, enqueueReceipts });
        }
        if (job.name === MOBILE_PUSH_RECEIPTS_JOB && Array.isArray(job.data?.entries)) {
            if (!isMobilePushEnabled(deps.env)) return { skipped: "disabled" as const };
            return await checkReceipts(job.data.entries, { log, ...deps });
        }
        return { skipped: "unknown_job" as const };
    } catch (err: any) {
        log?.error?.({ err: err?.message, job: job.name }, "[MOBILE_PUSH] job failed");
        return { skipped: "error" as const };
    }
}
