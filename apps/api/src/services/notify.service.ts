/**
 * notify(): the producer every feature uses to put something in a person's bell (mentions, assignments,
 * approvals, replies). It writes to the existing `notifications` table through createNotification and so
 * shows up in GET /api/v1/notifications unchanged; the entity pointer travels in the existing `data` JSON.
 *
 * Rules:
 *  - the recipient must be able to open the workspace (never notify a stranger about another tenant's object);
 *  - respects user_notification_prefs: in_app_enabled = 0 mutes everything, and the per-type switches that
 *    exist (notify_lead_accepted, notify_lead_replied, notify_lead_engaged, notify_campaign_complete,
 *    notify_campaign_daily, notify_system_alerts, notify_weekly_report) mute their own types;
 *  - hands the notification to the mobile push service (services/push/push.service.ts), which enqueues a push for the types that have a push category;
 *  - publishes a `notification.created` realtime signal to the recipient (services/realtime.service.ts);
 *  - never throws: a failed notification must not fail the feature that produced it. Check `success`.
 */
import { queryOne } from "@plutomis/db";
import { isEntityType, type EntityType } from "@plutomis/shared-constants";
import { createNotification } from "./create-notification.service.js";
import { resolveWorkspaceAccess } from "../lib/workspace-role.js";
import { publish } from "./realtime.service.js";
import { pushForNotification } from "./push/push.service.js";

export type NotifyInput = {
    workspace_id: string;
    user_id: string;
    /** short machine name, at most 50 characters: "mention", "task_assigned", "approval_requested", "lead_replied" ... */
    type: string;
    title: string;
    body: string;
    entity_type?: EntityType | null;
    entity_id?: string | null;
    /** where the bell should take the user; a relative app path such as /tasks/123 */
    action_url?: string | null;
};

export type NotifyResult = {
    success: boolean;
    notification_id?: string;
    skipped?: "invalid" | "not_a_member" | "muted_in_app" | "muted_type";
    error?: string;
};

/** notification type -> the preference column that mutes it. Types not listed are only subject to in_app_enabled. */
export const TYPE_PREF_COLUMN: Record<string, string> = {
    lead_accepted: "notify_lead_accepted",
    lead_replied: "notify_lead_replied",
    lead_engaged: "notify_lead_engaged",
    campaign_complete: "notify_campaign_complete",
    campaign_daily: "notify_campaign_daily",
    system_alert: "notify_system_alerts",
    weekly_report: "notify_weekly_report",
};

const noopLog = { info() {}, warn() {}, error() {} };

export async function notify(db: unknown, input: NotifyInput, log: any = noopLog): Promise<NotifyResult> {
    const title = String(input.title ?? "").trim().slice(0, 255);
    const body = String(input.body ?? "").trim().slice(0, 2000);
    const type = String(input.type ?? "").trim();
    if (!input.workspace_id || !input.user_id || !type || type.length > 50 || !title || !body) {
        return { success: false, skipped: "invalid", error: "workspace_id, user_id, type (50 chars max), title and body are required" };
    }
    if ((input.entity_type && !isEntityType(input.entity_type)) || (input.entity_type && !input.entity_id)) {
        return { success: false, skipped: "invalid", error: "entity_type must be a known type and come with entity_id" };
    }
    try {
        const access = await resolveWorkspaceAccess(input.user_id, input.workspace_id, log);
        if (!access) return { success: true, skipped: "not_a_member" };

        // mobile push: enqueues a job and returns; it has its own per person switches and quiet hours, and does nothing unless MOBILE_PUSH_ENABLED=true
        pushForNotification({ ...input, type, title, body }, log);

        const prefs = (await queryOne(`SELECT * FROM user_notification_prefs WHERE user_id = ? LIMIT 1`, [input.user_id])) as any;
        if (prefs) {
            if (prefs.in_app_enabled === 0 || prefs.in_app_enabled === false) return { success: true, skipped: "muted_in_app" };
            const column = TYPE_PREF_COLUMN[type];
            if (column && (prefs[column] === 0 || prefs[column] === false)) return { success: true, skipped: "muted_type" };
        }

        const created = await createNotification(
            db,
            {
                user_id: input.user_id,
                workspace_id: input.workspace_id,
                type,
                title,
                body,
                data: input.entity_type ? { entity_type: input.entity_type, entity_id: input.entity_id } : undefined,
                channel: "in_app",
                action_url: input.action_url ? String(input.action_url).slice(0, 500) : undefined,
            },
            log,
        );
        if (!created.success) return { success: false, error: created.error };
        // the bell refetches on this signal; publish never throws
        void publish(input.workspace_id, { type: "notification.created", audience: [input.user_id], notification_id: created.notification_id });
        return { success: true, notification_id: created.notification_id };
    } catch (err: any) {
        log.error?.({ error: err?.message }, "[NOTIFY] failed");
        return { success: false, error: err?.message ?? "notify failed" };
    }
}
