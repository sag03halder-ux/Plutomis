import { z } from "zod";
import { listNotifications } from "../../services/list-notifications.service.js";
import { markNotificationsRead } from "../../services/mark-notifications-read.service.js";
import { getNotificationPrefs } from "../../services/get-notification-prefs.service.js";
import { updateNotificationPrefs } from "../../services/update-notification-prefs.service.js";
const listNotificationsQuerystring = z.object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).optional(),
    unread_only: z.coerce.boolean().optional(),
    type: z.string().optional(),
    channel: z.string().optional(),
});
const markReadBody = z.object({
    notification_ids: z.array(z.string().uuid()).optional(),
    mark_all_read: z.boolean().optional(),
}).refine((data) => data.notification_ids !== undefined || data.mark_all_read !== undefined, { message: "Either notification_ids or mark_all_read must be provided" });
const updatePrefsBody = z.object({
    email_enabled: z.boolean().optional(),
    push_enabled: z.boolean().optional(),
    in_app_enabled: z.boolean().optional(),
    digest_mode: z.string().optional(),
    digest_frequency: z.string().optional(),
    quiet_hours_start: z.string().optional(),
    quiet_hours_end: z.string().optional(),
    timezone: z.string().optional(),
    notify_lead_accepted: z.boolean().optional(),
    notify_lead_replied: z.boolean().optional(),
    notify_lead_engaged: z.boolean().optional(),
    notify_campaign_complete: z.boolean().optional(),
    notify_campaign_daily: z.boolean().optional(),
    notify_system_alerts: z.boolean().optional(),
    notify_weekly_report: z.boolean().optional(),
    fcm_token: z.string().optional(),
    apns_token: z.string().optional(),
});
const notificationsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.get("/api/v1/notifications", async (request, reply) => {
        const userId = request.auth.userId;
        if (!userId) {
            return reply.code(401).send({ success: false, error: "Missing user ID" });
        }
        const qs = listNotificationsQuerystring.parse(request.query);
        const result = await listNotifications(fastify.db, {
            user_id: userId,
            limit: qs.limit,
            offset: qs.offset,
            unread_only: qs.unread_only,
            type: qs.type,
            channel: qs.channel,
        }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/notifications/read", async (request, reply) => {
        const userId = request.auth.userId;
        if (!userId) {
            return reply.code(401).send({ success: false, error: "Missing user ID" });
        }
        const body = markReadBody.parse(request.body);
        const result = await markNotificationsRead(fastify.db, {
            user_id: userId,
            notification_ids: body.notification_ids,
            mark_all_read: body.mark_all_read,
        }, fastify.log);
        return reply.send(result);
    });
    fastify.get("/api/v1/notifications/prefs", async (request, reply) => {
        const userId = request.auth.userId;
        if (!userId) {
            return reply.code(401).send({ success: false, error: "Missing user ID" });
        }
        const result = await getNotificationPrefs(fastify.db, { user_id: userId }, fastify.log);
        return reply.send(result);
    });
    fastify.put("/api/v1/notifications/prefs", async (request, reply) => {
        const userId = request.auth.userId;
        if (!userId) {
            return reply.code(401).send({ success: false, error: "Missing user ID" });
        }
        const body = updatePrefsBody.parse(request.body);
        const result = await updateNotificationPrefs(fastify.db, { user_id: userId, ...body }, fastify.log);
        return reply.send(result);
    });
};
export default notificationsRoutes;
