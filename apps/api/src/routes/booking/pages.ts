/**
 * Booking page routes (stage K5): the page settings for hosts and the public pages for visitors. Logic lives in
 * services/booking/booking-pages.service.ts; the booking core's routes (routes/booking/index.ts) are unchanged.
 *
 * Authenticated (behind authenticate + verifyWorkspaceAccess, workspace from the x-workspace-id header):
 *   GET /api/v1/booking/page[?user_id]            { page | null, suggested_slug, meeting_types[] }   own page; owner and admin may name a user
 *   PUT /api/v1/booking/page                      create or update (a partial body updates); 409 `slug_taken`, 409 `stale`
 *   GET /api/v1/booking/page/slug-check?slug=     { available, reason }
 *   POST   /api/v1/booking/page/image/:kind[?user_id&version]   multipart, one webp/jpeg/png file (photo | cover | logo) -> { page }; 20 per hour per user
 *   DELETE /api/v1/booking/page/image/:kind[?user_id&version]   -> { page }
 * Public (no login, strict rate limits, zod validated, no internal ids, no host email; every bad slug or token is the same 404):
 *   GET  /api/v1/booking/public/page/:slug                       { page{title,intro,accent,host_name,headline,about,cover_preset,photo_url,cover_url,logo_url,links[]}, meeting_types[{key,...}] }
 *   GET  /api/v1/booking/public/page/:slug/image/:kind           the picture (photo | cover | logo), locked-down headers, immutable cache (the URL carries ?v=)
 *   POST /api/v1/booking/public/page/:slug/slots                 { meeting_type, from, to, attendee_timezone } -> slots with slot_token
 *   POST /api/v1/booking/public/page/:slug/book                  { meeting_type, slot_token, starts_at, attendee_*, idempotency_key } -> 201 { booking }
 *   GET  /api/v1/booking/public/manage/:token                    the booking as the visitor may see it, with can_reschedule / can_cancel
 *   POST /api/v1/booking/public/manage/:token/slots | reschedule | cancel
 *   GET  /api/v1/booking/public/manage/:token/ics                text/calendar
 */
import { requestIp } from "../../lib/geo.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { parseWithViolations, violationBody } from "../../lib/limits-zod.js";
import { pageImageKindParam, pageImageQuery, manageCancelBody, manageRescheduleBody, manageSlotsBody, manageTokenParam, publicPageBookBody, publicSlotsBody, publicSlugParam, putPageBody, slugCheckQuery } from "../../lib/booking-page-schemas.js";
import { BookingError, type BookingCtx } from "../../services/booking/common.js";
import { openPublicPageImage, prepareImageChange, removeHostPageImage, setHostPageImage } from "../../services/booking/booking-page-images.service.js";
import { MAX_IMAGE_BYTES } from "../../lib/booking-image.js";
import { Readable } from "node:stream";
import { checkSlug, getHostPage, manageCancel, manageIcs, manageReschedule, manageSlots, manageView, publicPageBook, publicPageSlots, publicPageView, putHostPage } from "../../services/booking/booking-pages.service.js";

const ctxOf = (request: any): BookingCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });

function sendError(reply: any, err: BookingError) {
    if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
    return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
}
const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
    try {
        return await fn(request, reply);
    } catch (err: any) {
        if (err instanceof BookingError) return sendError(reply, err);
        if (err instanceof RangeError) return reply.code(400).send(violationBody([{ field: "request", message: err.message }]));
        if (err?.code === "ER_NO_SUCH_TABLE" && /booking_pages/.test(String(err.message))) {
            return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Booking pages need database migration 52." } });
        }
        if (err?.code === "ER_BAD_FIELD_ERROR" && /booking_pages|headline|about|cover_preset|links_json|photo_|cover_|logo_/.test(String(err.message))) {
            return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Booking page profiles need database migration 96." } });
        }
        throw err;
    }
};

const publicNotFound = (reply: any) => reply.code(404).send({ success: false, error: { code: "not_found", message: "This link is not valid" } });
const strict = (max: number) => ({ config: { rateLimit: { max, timeWindow: 60 * 1000 } } });
/** A 404 from a public flow is always the same body, whatever was wrong with the slug or the token. */
const publicHandle = (fn: (request: any, reply: any) => Promise<unknown>) =>
    handle(async (request, reply) => {
        try {
            return await fn(request, reply);
        } catch (err) {
            if (err instanceof BookingError && err.status === 404) return publicNotFound(reply);
            throw err;
        }
    });

const bookingPageRoutes = async (fastify: any) => {
    await fastify.register(async (pub: any) => {
        pub.get("/api/v1/booking/public/page/:slug", strict(60), publicHandle(async (request: any, reply: any) => {
            const slug = publicSlugParam.safeParse(request.params.slug);
            if (!slug.success) return publicNotFound(reply);
            return reply.header("cache-control", "no-store").send({ success: true, ...(await publicPageView(slug.data)) });
        }));

        pub.get("/api/v1/booking/public/page/:slug/image/:kind", strict(60), publicHandle(async (request: any, reply: any) => {
            const slug = publicSlugParam.safeParse(request.params.slug);
            const kind = pageImageKindParam.safeParse(request.params.kind);
            if (!slug.success || !kind.success) return publicNotFound(reply);
            const img = await openPublicPageImage(slug.data, kind.data, fastify.r2);
            reply
                .header("content-type", img.mime)
                .header("x-content-type-options", "nosniff")
                .header("content-security-policy", "default-src 'none'; sandbox")
                .header("cache-control", "public, max-age=31536000, immutable")
                .header("cross-origin-resource-policy", "cross-origin");
            if (img.length) reply.header("content-length", img.length);
            return reply.send(Readable.fromWeb(img.body as any));
        }));

        pub.post("/api/v1/booking/public/page/:slug/slots", strict(40), publicHandle(async (request: any, reply: any) => {
            const slug = publicSlugParam.safeParse(request.params.slug);
            if (!slug.success) return publicNotFound(reply);
            const body = parseWithViolations(publicSlotsBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.header("cache-control", "no-store").send({ success: true, ...(await publicPageSlots(slug.data, body)) });
        }));

        pub.post("/api/v1/booking/public/page/:slug/book", strict(8), publicHandle(async (request: any, reply: any) => {
            const slug = publicSlugParam.safeParse(request.params.slug);
            if (!slug.success) return publicNotFound(reply);
            const body = parseWithViolations(publicPageBookBody, request.body ?? {}, reply);
            if (!body) return;
            const { booking, created } = await publicPageBook(slug.data, body);
            return reply.code(created ? 201 : 200).header("cache-control", "no-store").send({ success: true, booking });
        }));

        pub.get("/api/v1/booking/public/manage/:token", strict(40), publicHandle(async (request: any, reply: any) => {
            const t = manageTokenParam.safeParse(request.params.token);
            if (!t.success) return publicNotFound(reply);
            return reply.header("cache-control", "no-store").send({ success: true, ...(await manageView(t.data)) });
        }));

        pub.post("/api/v1/booking/public/manage/:token/slots", strict(40), publicHandle(async (request: any, reply: any) => {
            const t = manageTokenParam.safeParse(request.params.token);
            if (!t.success) return publicNotFound(reply);
            const body = parseWithViolations(manageSlotsBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.header("cache-control", "no-store").send({ success: true, ...(await manageSlots(t.data, body)) });
        }));

        pub.post("/api/v1/booking/public/manage/:token/reschedule", strict(8), publicHandle(async (request: any, reply: any) => {
            const t = manageTokenParam.safeParse(request.params.token);
            if (!t.success) return publicNotFound(reply);
            const body = parseWithViolations(manageRescheduleBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.header("cache-control", "no-store").send({ success: true, ...(await manageReschedule(t.data, body)) });
        }));

        pub.post("/api/v1/booking/public/manage/:token/cancel", strict(8), publicHandle(async (request: any, reply: any) => {
            const t = manageTokenParam.safeParse(request.params.token);
            if (!t.success) return publicNotFound(reply);
            const body = parseWithViolations(manageCancelBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.header("cache-control", "no-store").send({ success: true, ...(await manageCancel(t.data, body)) });
        }));

        pub.get("/api/v1/booking/public/manage/:token/ics", strict(30), publicHandle(async (request: any, reply: any) => {
            const t = manageTokenParam.safeParse(request.params.token);
            if (!t.success) return publicNotFound(reply);
            const ics = await manageIcs(t.data);
            return reply.header("content-type", "text/calendar; charset=utf-8").header("content-disposition", 'attachment; filename="meeting.ics"').header("cache-control", "no-store").send(ics);
        }));
    });

    await fastify.register(async (api: any) => {
        api.addHook("preHandler", fastify.authenticate);
        api.addHook("preHandler", verifyWorkspaceAccess);

        const hostOf = (request: any) => (typeof request.query?.user_id === "string" && request.query.user_id ? request.query.user_id : request.auth.userId) as string;

        api.get("/api/v1/booking/page", handle(async (request: any, reply: any) => reply.send({ success: true, ...(await getHostPage(ctxOf(request), hostOf(request))) })));

        api.get("/api/v1/booking/page/slug-check", handle(async (request: any, reply: any) => {
            const q = parseWithViolations(slugCheckQuery, request.query ?? {}, reply);
            if (!q) return;
            return reply.send({ success: true, ...(await checkSlug(ctxOf(request), q.user_id ?? request.auth.userId, q.slug)) });
        }));

        api.put("/api/v1/booking/page", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(putPageBody, request.body ?? {}, reply);
            if (!body) return;
            const { user_id, workspace_id: _w, ...fields } = body;
            return reply.send({ success: true, page: await putHostPage(ctxOf(request), user_id ?? request.auth.userId, fields) });
        }));

        const imageGuard = (request: any, reply: any) => {
            const kind = pageImageKindParam.safeParse(request.params.kind);
            if (!kind.success) {
                reply.code(400).send(violationBody([{ field: "kind", message: kind.error.issues[0]?.message ?? "kind is not valid" }]));
                return null;
            }
            const q = parseWithViolations(pageImageQuery, request.query ?? {}, reply);
            if (!q) return null;
            return { kind: kind.data, hostUserId: q.user_id ?? (request.auth.userId as string), version: q.version };
        };

        // 20 uploads per hour per user. Keyed on the signed-in user (the rate limit runs after authentication for this route).
        const uploadLimit = { config: { rateLimit: { max: 20, timeWindow: 60 * 60 * 1000, hook: "preHandler", keyGenerator: (req: any) => `bpimg:${req.auth?.userId ?? requestIp(req)}` } } };

        api.post("/api/v1/booking/page/image/:kind", uploadLimit, handle(async (request: any, reply: any) => {
            const g = imageGuard(request, reply);
            if (!g) return;
            // who may change this page, and whether storage exists, are decided before any byte of the file is read
            await prepareImageChange(ctxOf(request), g.hostUserId, { r2: fastify.r2, version: g.version });
            if (!request.isMultipart?.()) return reply.code(415).send({ success: false, error: { code: "unsupported_type", message: "Send the image as multipart/form-data" } });
            const part = await request.file({ limits: { fileSize: MAX_IMAGE_BYTES + 1, files: 1, fields: 5, parts: 6 } });
            if (!part) return reply.code(400).send(violationBody([{ field: "file", message: "No file in the request" }]));
            let bytes: Buffer;
            try {
                bytes = await part.toBuffer();
            } catch (err: any) {
                if (err?.code === "FST_REQ_FILE_TOO_LARGE") return reply.code(413).send({ success: false, error: { code: "too_large", message: "The image is larger than 3 MB" } });
                throw err;
            }
            if (part.file?.truncated || bytes.length > MAX_IMAGE_BYTES) return reply.code(413).send({ success: false, error: { code: "too_large", message: "The image is larger than 3 MB" } });
            return reply.send({ success: true, page: await setHostPageImage(ctxOf(request), g.hostUserId, g.kind, bytes, { r2: fastify.r2, version: g.version }) });
        }));

        api.delete("/api/v1/booking/page/image/:kind", handle(async (request: any, reply: any) => {
            const g = imageGuard(request, reply);
            if (!g) return;
            return reply.send({ success: true, page: await removeHostPageImage(ctxOf(request), g.hostUserId, g.kind, { r2: fastify.r2, version: g.version }) });
        }));
    });
};

export default bookingPageRoutes;
