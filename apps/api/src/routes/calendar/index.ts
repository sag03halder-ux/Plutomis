/**
 * Calendar API (Google connector, stage K1). Logic lives in services/calendar/connections.service.ts.
 *
 *   GET    /api/v1/calendar/connections               my connections (owners and admins: the whole workspace) { connections[] }
 *   POST   /api/v1/calendar/google/start              { return_to? } -> { url, expires_in } (also sets the browser-binding cookie)
 *   GET    /api/v1/calendar/google/callback           Google redirects here; 302 back to the app with ?calendar=connected|error
 *   POST   /api/v1/calendar/connections/:id/disconnect  revoke at Google (best effort), delete tokens -> { id, status, google_revoked }
 *   GET    /api/v1/calendar/connections/:id/calendars { calendars[] }
 *   PATCH  /api/v1/calendar/calendars/:id             { selected_for_availability?, selected_for_booking? } -> { calendar }
 *   POST   /api/v1/calendar/connections/:id/test      free/busy for the next 24 hours -> { ok, calendars_checked, busy_blocks, ... }
 *   POST   /api/v1/calendar/connections/:id/sync      "sync now" (stage K3) -> { requested, needs_reconnect }
 *   GET    /api/v1/calendar/external-events?from&to&host_user_id?  mirror of Google events for the calendar page (stage K3)
 *                                                     -> { events[{ id, calendar_id, starts_at, ends_at, all_day, status, transparency, event_type,
 *                                                        title|null, booking_id|null, owner_user_id, is_mine }] }. Titles only for your own calendars
 *                                                        and only when you opted in; owners and admins also get the others as busy blocks.
 *   POST   /api/v1/webhooks/google-calendar           PUBLIC. Google push notification (headers only). Always answers 200 (or 429 when
 *                                                     rate limited); see services/calendar/sync/channels.ts for what it verifies.
 *
 * Responses: { success: true, data }. Errors: { success: false, error: { code, message } }, validation errors add
 * `violations[]`. While CALENDAR_GOOGLE_ENABLED is off (or the OAuth client is not configured) every route answers 503
 * `calendar_disabled` / `calendar_not_configured`. A connection or calendar that is missing, in another workspace, or
 * someone else's is the same 404; viewers may only read.
 *
 * The callback is deliberately outside the session hooks (the browser arrives from Google); see the service for how `state`
 * protects it.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations, violationBody } from "../../lib/limits-zod.js";
import { getCalendarConfig } from "../../services/calendar/config.js";
import { handleNotification } from "../../services/calendar/sync/channels.js";
import { listMirrorBlocks } from "../../services/calendar/sync/mirror.js";
import {
    BINDER_COOKIE, CalendarError, assertCalendarAvailable, completeGoogleCallback, disconnectConnection, listConnectionCalendars, listConnections, requestConnectionSync, startGoogleAuth, testConnection, updateCalendar,
} from "../../services/calendar/connections.service.js";
import type { CalendarCtx } from "../../services/calendar/connections.service.js";

const startBody = z.object({ return_to: z.string().max(200).optional() }).strict();
const patchBody = z
    .object({ selected_for_availability: z.boolean().optional(), selected_for_booking: z.boolean().optional(), show_titles: z.boolean().optional() })
    .strict()
    .refine((b) => b.selected_for_availability !== undefined || b.selected_for_booking !== undefined || b.show_titles !== undefined, { message: "send selected_for_availability, selected_for_booking or show_titles" });
const eventsQuery = z
    .object({ from: z.string().max(40), to: z.string().max(40), host_user_id: z.string().max(255).optional() })
    .strict();
const callbackQuery = z.object({ code: z.string().max(2048).optional(), state: z.string().max(200).optional(), error: z.string().max(100).optional() }).passthrough();

const CALLBACK_PATH = "/api/v1/calendar/google/callback";
const WEBHOOK_ROUTE = "/api/v1/webhooks/google-calendar";

const ctxOf = (req: any): CalendarCtx => ({ workspaceId: req.workspace.id, userId: req.auth.userId, role: req.workspace.role, log: req.log });

function sendError(reply: any, err: CalendarError) {
    if (err.violations) return reply.code(err.status).send(violationBody(err.violations));
    return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
}

/** Runs a handler and turns CalendarError into its HTTP answer. */
const handle = (fn: (req: any, reply: any) => Promise<unknown>) => async (req: any, reply: any) => {
    try {
        return await fn(req, reply);
    } catch (err: any) {
        if (err instanceof CalendarError) return sendError(reply, err);
        if (err?.code === "ER_NO_SUCH_TABLE" && /calendar/.test(String(err.message))) {
            return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Calendar connections need database migration 45." } });
        }
        throw err;
    }
};

const calendarRoutes = async (fastify: any) => {
    // The callback: no session, no workspace header. Google sends the browser here.
    // logLevel "warn": Fastify's per-request info lines would log the URL with the authorisation code and state in it.
    fastify.get(CALLBACK_PATH, { logLevel: "warn", config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request: any, reply: any) => {
        const q = callbackQuery.safeParse(request.query ?? {});
        const query = q.success ? q.data : {};
        const result = await completeGoogleCallback(
            { code: query.code, state: query.state, error: query.error, binder: request.cookies?.[BINDER_COOKIE] },
            { log: request.log },
        );
        reply.clearCookie(BINDER_COOKIE, { path: CALLBACK_PATH });
        return reply.code(302).header("cache-control", "no-store").header("referrer-policy", "no-referrer").header("location", result.redirectUrl).send();
    });

    // Google's push notifications: no session, no workspace header, headers only. It answers 200 whatever it decided, so a forger
    // learns nothing; a real channel is found by id, its token and resource id are checked in constant time, replays are dropped
    // and nothing in the request is trusted beyond that (see services/calendar/sync/channels.ts). The IP limit is generous because
    // Google's senders share addresses; a verified channel is also limited per channel.
    // logLevel "warn": the request log line would carry nothing secret, but a flood must not flood the log either.
    fastify.post(WEBHOOK_ROUTE, { logLevel: "warn", config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (request: any, reply: any) => {
        const outcome = await handleNotification(request.headers ?? {});
        if (!outcome.accepted && (outcome.reason === "bad_token" || outcome.reason === "bad_resource")) {
            request.log.warn({ reason: outcome.reason }, "[CALENDAR] push notification failed verification");
        }
        if (!outcome.accepted && outcome.reason === "error") return reply.code(500).send();
        return reply.code(200).send();
    });

    await fastify.register(async (scope: any) => {
        scope.addHook("preHandler", fastify.authenticate);
        scope.addHook("preHandler", verifyWorkspaceAccess);
        hideForeignReferencesOnRoutes(scope);

        scope.get("/api/v1/calendar/connections", handle(async (req, reply) => {
            return reply.send({ success: true, data: await listConnections(ctxOf(req)) });
        }));

        scope.post("/api/v1/calendar/google/start", handle(async (req, reply) => {
            const body = parseWithViolations(startBody, req.body ?? {}, reply);
            if (!body) return;
            const started = await startGoogleAuth(ctxOf(req), { returnTo: body.return_to, requestOrigin: typeof req.headers.origin === "string" ? req.headers.origin : null });
            // Binds the callback to this browser. SameSite=None because the app and the API can be on different sites;
            // it is only sent to the callback path and is useless without the state.
            const secure = getCalendarConfig().redirectUri.startsWith("https://");
            reply.setCookie(BINDER_COOKIE, started.binder, { path: CALLBACK_PATH, httpOnly: true, secure, sameSite: secure ? "none" : "lax", maxAge: started.expiresInSeconds });
            return reply.send({ success: true, data: { url: started.url, expires_in: started.expiresInSeconds } });
        }));

        scope.post("/api/v1/calendar/connections/:id/disconnect", handle(async (req, reply) => {
            return reply.send({ success: true, data: await disconnectConnection(ctxOf(req), req.params.id) });
        }));

        scope.get("/api/v1/calendar/connections/:id/calendars", handle(async (req, reply) => {
            return reply.send({ success: true, data: await listConnectionCalendars(ctxOf(req), req.params.id) });
        }));

        scope.patch("/api/v1/calendar/calendars/:id", handle(async (req, reply) => {
            // Check availability first so a disabled connector answers 503 before validation.
            assertCalendarAvailable();
            const body = parseWithViolations(patchBody, req.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, data: await updateCalendar(ctxOf(req), req.params.id, body) });
        }));

        scope.post("/api/v1/calendar/connections/:id/test", handle(async (req, reply) => {
            return reply.send({ success: true, data: await testConnection(ctxOf(req), req.params.id) });
        }));

        scope.post("/api/v1/calendar/connections/:id/sync", handle(async (req, reply) => {
            return reply.send({ success: true, data: await requestConnectionSync(ctxOf(req), req.params.id) });
        }));

        scope.get("/api/v1/calendar/external-events", handle(async (req, reply) => {
            assertCalendarAvailable();
            const q = parseWithViolations(eventsQuery, req.query ?? {}, reply);
            if (!q) return;
            const from = Date.parse(q.from);
            const to = Date.parse(q.to);
            if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
                return reply.code(400).send(violationBody([{ field: "to", message: "from and to must be ISO dates and to must be after from" }]));
            }
            if (to - from > 62 * 24 * 3600_000) return reply.code(400).send(violationBody([{ field: "to", message: "the range may not exceed 62 days" }]));
            const ctx = ctxOf(req);
            try {
                const events = await listMirrorBlocks(ctx.workspaceId, { from, to, userId: ctx.userId, role: ctx.role, hostUserId: q.host_user_id ?? null });
                return reply.send({ success: true, data: { events } });
            } catch (err: any) {
                if (err?.code === "ER_NO_SUCH_TABLE") return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Calendar sync needs database migration 50." } });
                throw err;
            }
        }));
    });
};

export default calendarRoutes;
