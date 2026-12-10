/**
 * /api/v1/me/push: the signed-in user's push devices and preferences (mobile app, docs/MOBILE_BACKEND.md).
 *
 *   POST   /api/v1/me/push/devices          register or refresh this device's push token
 *   DELETE /api/v1/me/push/devices/:token   revoke one of the user's own tokens (sign out)
 *   GET    /api/v1/me/push/preferences      categories (with defaults), quiet hours, time zone
 *   PUT    /api/v1/me/push/preferences      change any of them; only the keys sent change
 *
 * Everything is keyed by request.auth.userId. These routes work whether or not MOBILE_PUSH_ENABLED is on: the switch only controls sending.
 */
import { z } from "zod";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import { PUSH_CATEGORIES, PUSH_PLATFORMS, HHMM, isExpoPushToken, isValidTimezone, isMobilePushEnabled } from "../../lib/mobile-push.js";
import { registerDevice, revokeOwnDevice } from "../../services/push/devices.service.js";
import { getPreferences, savePreferences } from "../../services/push/preferences.service.js";

const registerBody = z
    .object({
        token: z.string().trim().min(10).max(255),
        platform: z.enum(PUSH_PLATFORMS),
        workspace_id: z.string().trim().min(1).max(255).optional(),
        app_version: z.string().trim().min(1).max(32).optional(),
        device_name: z.string().trim().min(1).max(120).optional(),
    })
    .strict()
    .refine((b) => b.platform === "web" || isExpoPushToken(b.token), { path: ["token"], message: "An iOS or Android token must be an Expo push token (ExponentPushToken[...])" });

const tokenParams = z.object({ token: z.string().trim().min(10).max(255) });

const hhmm = z.string().regex(HHMM, "Use 24 hour time, HH:MM");
const categoriesPatch = z.object(Object.fromEntries(PUSH_CATEGORIES.map((c) => [c, z.boolean().optional()])) as Record<(typeof PUSH_CATEGORIES)[number], z.ZodOptional<z.ZodBoolean>>).strict();
const preferencesBody = z
    .object({
        categories: categoriesPatch.optional(),
        quiet_hours_start: hhmm.nullable().optional(),
        quiet_hours_end: hhmm.nullable().optional(),
        timezone: z.string().refine(isValidTimezone, "Unknown time zone (use an IANA name such as Asia/Kolkata)").optional(),
    })
    .strict()
    .refine((b) => (b.quiet_hours_start === undefined) === (b.quiet_hours_end === undefined), { path: ["quiet_hours_start"], message: "Send quiet_hours_start and quiet_hours_end together (null for both turns quiet hours off)" })
    .refine((b) => b.quiet_hours_start === undefined || (b.quiet_hours_start === null) === (b.quiet_hours_end === null), { path: ["quiet_hours_start"], message: "Quiet hours need both a start and an end, or neither" });

function invalid(reply: any, err: z.ZodError) {
    return reply.code(400).send({ success: false, error: { code: "validation_error", message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") } });
}

const mePushRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);

    fastify.post("/api/v1/me/push/devices", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "Missing user" } });
        const parsed = registerBody.safeParse(request.body);
        if (!parsed.success) return invalid(reply, parsed.error);
        const b = parsed.data;
        if (b.workspace_id && !(await resolveWorkspaceAccess(userId, b.workspace_id, request.log))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "You do not have access to that workspace" } });
        }
        const r = await registerDevice({ userId, workspaceId: b.workspace_id ?? null, platform: b.platform, token: b.token, appVersion: b.app_version ?? null, deviceName: b.device_name ?? null });
        return reply.code(r.created ? 201 : 200).send({ success: true, data: { id: r.id, registered: true, push_enabled: isMobilePushEnabled() } });
    });

    fastify.delete("/api/v1/me/push/devices/:token", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "Missing user" } });
        const parsed = tokenParams.safeParse(request.params);
        if (!parsed.success) return invalid(reply, parsed.error);
        const revoked = await revokeOwnDevice(userId, parsed.data.token);
        if (!revoked) return reply.code(404).send({ success: false, error: { code: "not_found", message: "No such device" } });
        return reply.send({ success: true, data: { revoked: true } });
    });

    fastify.get("/api/v1/me/push/preferences", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "Missing user" } });
        return reply.send({ success: true, data: await getPreferences(userId) });
    });

    fastify.put("/api/v1/me/push/preferences", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "Missing user" } });
        const parsed = preferencesBody.safeParse(request.body ?? {});
        if (!parsed.success) return invalid(reply, parsed.error);
        return reply.send({ success: true, data: await savePreferences(userId, parsed.data) });
    });
};

export default mePushRoutes;
