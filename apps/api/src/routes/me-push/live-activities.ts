/**
 * /api/v1/me/push/live-activities: where the app registers the tokens the Live Activity sender needs (docs/LIVE_ACTIVITIES.md section 2).
 *
 *   POST   /api/v1/me/push/live-activities            { platform, type: update | push_to_start | fcm, token, kind?, entity_id?, activity_id?, app_version? }
 *   DELETE /api/v1/me/push/live-activities/:token     revoke one of the caller's own tokens
 *   GET    /api/v1/me/push/live-activities/settings   the five switches (campaign is off until turned on)
 *   PUT    /api/v1/me/push/live-activities/settings   { kinds: { meeting?, plan?, triage?, notes?, campaign? } }, only the keys sent change
 *
 * Everything is keyed by request.auth.userId. The routes work whether or not the sender is switched on (MOBILE_PUSH_ENABLED and LIVE_ACTIVITIES_ENABLED).
 * The workspace is the optional x-workspace-id header: it is informational and checked against the caller's access, like the push device route.
 */
import { z } from "zod";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import { DEFAULT_BUNDLE_ID, isLiveActivitiesEnabled, LIVE_KINDS } from "../../lib/live-activities.js";
import { getLiveKinds, registerLiveToken, revokeOwnLiveToken, saveLiveKinds } from "../../services/live/tokens.service.js";

const registerBody = z
    .object({
        platform: z.enum(["ios", "android"]),
        type: z.enum(["update", "push_to_start", "fcm"]),
        token: z.string().trim().min(10).max(512),
        kind: z.enum(LIVE_KINDS).optional(),
        entity_id: z.string().trim().min(1).max(64).optional(),
        activity_id: z.string().trim().min(1).max(64).optional(),
        app_version: z.string().trim().min(1).max(32).optional(),
    })
    .strict()
    .refine((b) => (b.type === "fcm" ? b.platform === "android" : b.platform === "ios"), { path: ["type"], message: "fcm tokens are Android; update and push_to_start tokens are iOS" })
    .refine((b) => b.type !== "update" || (!!b.kind && !!b.entity_id), { path: ["kind"], message: "An update token needs the kind and entity_id of its activity" });

const tokenParams = z.object({ token: z.string().trim().min(10).max(512) });
const kindsPatch = z.object(Object.fromEntries(LIVE_KINDS.map((k) => [k, z.boolean().optional()])) as Record<(typeof LIVE_KINDS)[number], z.ZodOptional<z.ZodBoolean>>).strict();
const settingsBody = z.object({ kinds: kindsPatch }).strict();

const invalid = (reply: any, err: z.ZodError) =>
    reply.code(400).send({ success: false, error: { code: "validation_error", message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") } });
const unauthorized = (reply: any) => reply.code(401).send({ success: false, error: { code: "unauthorized", message: "Missing user" } });

const liveActivitiesRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);

    fastify.post("/api/v1/me/push/live-activities", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return unauthorized(reply);
        const parsed = registerBody.safeParse(request.body);
        if (!parsed.success) return invalid(reply, parsed.error);
        const b = parsed.data;
        const header = request.headers["x-workspace-id"];
        const workspaceId = typeof header === "string" && header ? header : null;
        if (workspaceId && !(await resolveWorkspaceAccess(userId, workspaceId, request.log))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "You do not have access to that workspace" } });
        }
        const r = await registerLiveToken({
            userId, workspaceId, platform: b.platform, type: b.type, token: b.token, kind: b.kind ?? null, entityId: b.entity_id ?? null, activityId: b.activity_id ?? null,
            bundleId: process.env.APNS_BUNDLE_ID?.trim() || DEFAULT_BUNDLE_ID, appVersion: b.app_version ?? null,
        });
        return reply.send({ success: true, data: { id: r.id, registered: true, created: r.created, live_activities_enabled: isLiveActivitiesEnabled() } });
    });

    fastify.delete("/api/v1/me/push/live-activities/:token", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return unauthorized(reply);
        const parsed = tokenParams.safeParse(request.params);
        if (!parsed.success) return invalid(reply, parsed.error);
        if (!(await revokeOwnLiveToken(userId, parsed.data.token))) return reply.code(404).send({ success: false, error: { code: "not_found", message: "No such token" } });
        return reply.send({ success: true, data: { revoked: true } });
    });

    fastify.get("/api/v1/me/push/live-activities/settings", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return unauthorized(reply);
        return reply.send({ success: true, data: { kinds: await getLiveKinds(userId) } });
    });

    fastify.put("/api/v1/me/push/live-activities/settings", async (request: any, reply: any) => {
        const userId = request.auth?.userId as string | undefined;
        if (!userId) return unauthorized(reply);
        const parsed = settingsBody.safeParse(request.body ?? {});
        if (!parsed.success) return invalid(reply, parsed.error);
        return reply.send({ success: true, data: { kinds: await saveLiveKinds(userId, parsed.data.kinds) } });
    });
};

export default liveActivitiesRoutes;
