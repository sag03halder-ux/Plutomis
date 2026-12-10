/**
 * Booking API (stage K2). Contract: authenticated routes sit behind authenticate + verifyWorkspaceAccess (workspace from the
 * x-workspace-id header), errors are `{ success:false, error:{ code, message } }`, validation errors add `violations[]`, a stale
 * write is 409 `stale`, and an id that is missing or in another workspace is the same 404. Viewers read, a host manages their
 * own schedule, meeting types and bookings, owner and admin manage everything.
 *
 *   GET/POST        /api/v1/booking/schedules                       list (?user_id) / create
 *   GET/PATCH/DELETE /api/v1/booking/schedules/:id                  PATCH may replace `weekly` and `exceptions`
 *   POST            /api/v1/booking/schedules/:id/rules             add one rule; DELETE .../rules/:ruleId
 *   GET/POST        /api/v1/booking/meeting-types                   list / create
 *   GET/PATCH/DELETE /api/v1/booking/meeting-types/:id
 *   POST            /api/v1/booking/slots                           { meeting_type_id, from, to, attendee_timezone? } -> slots or the link-only URL
 *   POST/GET        /api/v1/booking/bookings                        create (Idempotency-Key header or idempotency_key) / list
 *   GET/PATCH       /api/v1/booking/bookings/:id
 *   POST            /api/v1/booking/bookings/:id/reschedule | cancel | outcome | ics-link
 *   GET             /api/v1/booking/bookings/:id/ics                text/calendar
 *   POST/DELETE     /api/v1/booking/links[/:id]                     lead-bound booking links
 * Public (no login, strict rate limits, zod validated, the token is the credential):
 *   GET   /api/v1/booking/links/resolve?token=                      what the booking page needs
 *   POST  /api/v1/booking/public/book                               token + slot + attendee fields
 *   GET   /api/v1/booking/public/ics/:token                         signed single-event ICS
 */
import { randomUUID } from "node:crypto";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations, violationBody } from "../../lib/limits-zod.js";
import {
    cancelBody, createBookingBody, createLinkBody, createMeetingTypeBody, createScheduleBody, listBookingsQuery, outcomeBody, patchBookingBody, publicBookBody,
    rescheduleBody, resolveLinkQuery, ruleBody, slotsBody, updateMeetingTypeBody, updateScheduleBody,
} from "../../lib/booking-schemas.js";
import { BookingError, forbidden, type BookingActor, type BookingCtx } from "../../services/booking/common.js";
import { cancelBooking, createBooking, getBookingDetail, listBookings, loadBooking, patchBooking, recordOutcome, rescheduleBooking } from "../../services/booking/bookings.service.js";
import { bookingIcs } from "../../services/booking/booking-ics.service.js";
import { createBookingLink, publicBook, resolveLinkForPage, revokeBookingLink, signIcsToken, verifyIcsToken } from "../../services/booking/links.service.js";
import { createMeetingType, deleteMeetingType, getMeetingType, listMeetingTypes, loadMeetingType, updateMeetingType } from "../../services/booking/meeting-types.service.js";
import { addRule, createSchedule, deleteRule, deleteSchedule, getSchedule, isAdminRole, listSchedules, requireWriter, updateSchedule } from "../../services/booking/schedules.service.js";
import { computeSlots } from "../../services/booking/slots.service.js";
import { MS } from "../../services/booking/tz.js";

const ctxOf = (request: any): BookingCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });
const actorOf = (request: any): BookingActor => ({ type: "user", id: request.auth.userId });

function sendError(reply: any, err: BookingError) {
    if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
    return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
}

/** BookingError becomes its HTTP answer; a bad zone id (RangeError from the tz module) is a 400; anything else goes to the global handler. */
const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
    try {
        return await fn(request, reply);
    } catch (err: any) {
        if (err instanceof BookingError) return sendError(reply, err);
        if (err instanceof RangeError) return reply.code(400).send(violationBody([{ field: "request", message: err.message }]));
        throw err;
    }
};

/** A member acts on bookings they host or created; owner and admin on all; viewers never write. */
function assertCanActOn(ctx: BookingCtx, row: any) {
    requireWriter(ctx);
    if (isAdminRole(ctx.role) || row.host_user_id === ctx.userId || row.created_by_id === ctx.userId) return;
    throw forbidden("You can only change meetings you host");
}

const publicNotFound = (reply: any) => reply.code(404).send({ success: false, error: { code: "not_found", message: "This link is not valid" } });
const strict = (max: number) => ({ config: { rateLimit: { max, timeWindow: 60 * 1000 } } });

const bookingRoutes = async (fastify: any) => {
    // DELETE requests from fetch clients often carry `content-type: application/json` with no body: treat that as an empty body.
    fastify.removeContentTypeParser("application/json");
    fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_request: any, body: any, done: any) => {
        if (body === "" || body === undefined) return done(null, undefined);
        try {
            done(null, JSON.parse(body as string));
        } catch (err: any) {
            err.statusCode = 400;
            done(err, undefined);
        }
    });

    // ---- public routes: no login. The signed or hashed token is the credential; every bad token is the same 404 ----------
    await fastify.register(async (pub: any) => {
        pub.get("/api/v1/booking/links/resolve", strict(30), handle(async (request: any, reply: any) => {
            const q = parseWithViolations(resolveLinkQuery, request.query ?? {}, reply);
            if (!q) return;
            try {
                const page = await resolveLinkForPage(q.token, { from: q.from, to: q.to, attendeeTimezone: q.attendee_timezone });
                return reply.header("cache-control", "no-store").send({ success: true, ...page });
            } catch (err) {
                if (err instanceof BookingError && err.status === 404) return publicNotFound(reply);
                throw err;
            }
        }));

        pub.post("/api/v1/booking/public/book", strict(10), handle(async (request: any, reply: any) => {
            const body = parseWithViolations(publicBookBody, request.body ?? {}, reply);
            if (!body) return;
            try {
                const { booking, created } = await publicBook({
                    token: body.token, slotToken: body.slot_token, startsAt: body.starts_at, attendeeName: body.attendee_name, attendeeEmail: body.attendee_email ?? null,
                    attendeeTimezone: body.attendee_timezone, notes: body.notes ?? null, answers: body.answers,
                });
                return reply.code(created ? 201 : 200).header("cache-control", "no-store").send({ success: true, booking });
            } catch (err) {
                if (err instanceof BookingError && err.status === 404) return publicNotFound(reply);
                throw err;
            }
        }));

        pub.get("/api/v1/booking/public/ics/:token", strict(30), handle(async (request: any, reply: any) => {
            const parsed = await verifyIcsToken(String(request.params.token ?? ""));
            if (!parsed) return publicNotFound(reply);
            try {
                const ics = await bookingIcs(parsed.workspaceId, parsed.bookingId);
                return reply.header("content-type", "text/calendar; charset=utf-8").header("content-disposition", 'attachment; filename="meeting.ics"').header("cache-control", "no-store").send(ics);
            } catch (err) {
                if (err instanceof BookingError && err.status === 404) return publicNotFound(reply);
                throw err;
            }
        }));
    });

    // ---- authenticated routes ------------------------------------------------------------------------------------------
    await fastify.register(async (api: any) => {
        api.addHook("preHandler", fastify.authenticate);
        api.addHook("preHandler", verifyWorkspaceAccess);
        hideForeignReferencesOnRoutes(api);

        // schedules
        api.get("/api/v1/booking/schedules", handle(async (request: any, reply: any) => {
            const userId = typeof request.query?.user_id === "string" ? request.query.user_id : undefined;
            return reply.send({ success: true, schedules: await listSchedules(ctxOf(request), { user_id: userId }) });
        }));
        api.post("/api/v1/booking/schedules", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(createScheduleBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(201).send({ success: true, schedule: await createSchedule(ctxOf(request), body as any) });
        }));
        api.get("/api/v1/booking/schedules/:id", handle(async (request: any, reply: any) => reply.send({ success: true, schedule: await getSchedule(ctxOf(request), request.params.id) })));
        api.patch("/api/v1/booking/schedules/:id", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(updateScheduleBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, schedule: await updateSchedule(ctxOf(request), request.params.id, body as any) });
        }));
        api.delete("/api/v1/booking/schedules/:id", handle(async (request: any, reply: any) => {
            await deleteSchedule(ctxOf(request), request.params.id);
            return reply.send({ success: true });
        }));
        api.post("/api/v1/booking/schedules/:id/rules", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(ruleBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(201).send({ success: true, schedule: await addRule(ctxOf(request), request.params.id, body) });
        }));
        api.delete("/api/v1/booking/schedules/:id/rules/:ruleId", handle(async (request: any, reply: any) => reply.send({ success: true, schedule: await deleteRule(ctxOf(request), request.params.id, request.params.ruleId) })));

        // meeting types
        api.get("/api/v1/booking/meeting-types", handle(async (request: any, reply: any) => {
            const q = request.query ?? {};
            return reply.send({ success: true, meeting_types: await listMeetingTypes(ctxOf(request), { host_user_id: typeof q.host_user_id === "string" ? q.host_user_id : undefined, active: q.active === "true" ? true : q.active === "false" ? false : undefined }) });
        }));
        api.post("/api/v1/booking/meeting-types", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(createMeetingTypeBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(201).send({ success: true, meeting_type: await createMeetingType(ctxOf(request), body) });
        }));
        api.get("/api/v1/booking/meeting-types/:id", handle(async (request: any, reply: any) => reply.send({ success: true, meeting_type: await getMeetingType(ctxOf(request), request.params.id) })));
        api.patch("/api/v1/booking/meeting-types/:id", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(updateMeetingTypeBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, meeting_type: await updateMeetingType(ctxOf(request), request.params.id, body) });
        }));
        api.delete("/api/v1/booking/meeting-types/:id", handle(async (request: any, reply: any) => {
            await deleteMeetingType(ctxOf(request), request.params.id);
            return reply.send({ success: true });
        }));

        // slots (read: every role)
        api.post("/api/v1/booking/slots", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(slotsBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            const mt = await loadMeetingType(ctx.workspaceId, body.meeting_type_id);
            if (mt.link_only_url) return reply.send({ success: true, mode: "link_only", url: mt.link_only_url, slots: [], provider_degraded: false });
            if (!mt.host_user_id) throw new BookingError(400, "invalid_request", "This meeting type has no host", { violations: [{ field: "meeting_type_id", message: "This meeting type has no host" }] });
            const result = await computeSlots({
                workspaceId: ctx.workspaceId, host: mt.host_user_id, meetingType: mt, from: body.from, to: body.to, attendeeTimezone: body.attendee_timezone ?? "UTC",
                excludeBookingId: body.exclude_booking_id, limit: body.limit,
            });
            return reply.send({ success: true, ...result });
        }));

        // bookings
        api.post("/api/v1/booking/bookings", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(createBookingBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            requireWriter(ctx);
            const mt = await loadMeetingType(ctx.workspaceId, body.meeting_type_id);
            if (!isAdminRole(ctx.role) && mt.host_user_id !== ctx.userId) throw forbidden("You can only book meetings you host");
            const header = request.headers["idempotency-key"];
            const key = (typeof header === "string" && header) || body.idempotency_key || randomUUID();
            const result = await createBooking(ctx.workspaceId, {
                meetingTypeId: body.meeting_type_id, hostUserId: body.host_user_id, startsAt: body.starts_at, attendeeName: body.attendee_name, attendeeEmail: body.attendee_email ?? null,
                // an address typed by the host is confirmed unless they say otherwise
                attendeeEmailConfirmed: body.attendee_email_confirmed ?? true, attendeeTimezone: body.attendee_timezone, leadId: body.lead_id ?? null, personId: body.person_id ?? null,
                notes: body.notes ?? null, answers: body.answers, source: body.source ?? "manual", idempotencyKey: key, offeredSlotToken: body.offered_slot_token, holdToken: body.hold_token,
                overrideAvailability: body.override_availability, actor: actorOf(request),
            });
            return reply.code(result.created ? 201 : 200).send({ success: true, ...result });
        }));
        api.get("/api/v1/booking/bookings", handle(async (request: any, reply: any) => {
            const q = parseWithViolations(listBookingsQuery, request.query ?? {}, reply);
            if (!q) return;
            return reply.send({ success: true, ...(await listBookings(ctxOf(request).workspaceId, q)) });
        }));
        api.get("/api/v1/booking/bookings/:id", handle(async (request: any, reply: any) => reply.send({ success: true, ...(await getBookingDetail(ctxOf(request).workspaceId, request.params.id)) })));
        api.patch("/api/v1/booking/bookings/:id", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(patchBookingBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            assertCanActOn(ctx, await loadBooking(ctx.workspaceId, request.params.id));
            return reply.send({ success: true, booking: await patchBooking(ctx.workspaceId, request.params.id, body, actorOf(request)) });
        }));
        api.post("/api/v1/booking/bookings/:id/reschedule", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(rescheduleBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            assertCanActOn(ctx, await loadBooking(ctx.workspaceId, request.params.id));
            const result = await rescheduleBooking(ctx.workspaceId, request.params.id, { startsAt: body.starts_at, offeredSlotToken: body.offered_slot_token, notifyAttendee: body.notify_attendee, overrideAvailability: body.override_availability, version: body.version, actor: actorOf(request) });
            return reply.send({ success: true, ...result });
        }));
        api.post("/api/v1/booking/bookings/:id/cancel", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(cancelBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            assertCanActOn(ctx, await loadBooking(ctx.workspaceId, request.params.id));
            const result = await cancelBooking(ctx.workspaceId, request.params.id, { reason: body.reason, cancelledBy: body.cancelled_by ?? "host", notifyAttendee: body.notify_attendee, version: body.version, actor: actorOf(request) });
            return reply.send({ success: true, ...result });
        }));
        api.post("/api/v1/booking/bookings/:id/outcome", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(outcomeBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            assertCanActOn(ctx, await loadBooking(ctx.workspaceId, request.params.id));
            return reply.send({ success: true, booking: await recordOutcome(ctx.workspaceId, request.params.id, { outcome: body.outcome, notes: body.notes, actor: actorOf(request) }) });
        }));
        api.get("/api/v1/booking/bookings/:id/ics", handle(async (request: any, reply: any) => {
            const ics = await bookingIcs(ctxOf(request).workspaceId, request.params.id);
            return reply.header("content-type", "text/calendar; charset=utf-8").header("content-disposition", 'attachment; filename="meeting.ics"').send(ics);
        }));
        api.post("/api/v1/booking/bookings/:id/ics-link", handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            const row = await loadBooking(ctx.workspaceId, request.params.id);
            const expires = Math.max(Date.parse(new Date(row.ends_at).toISOString()), Date.now()) + 30 * 24 * 60 * MS.MINUTE;
            return reply.send({ success: true, path: `/api/v1/booking/public/ics/${signIcsToken(ctx.workspaceId, row.id, expires)}` });
        }));

        // lead-bound links
        api.post("/api/v1/booking/links", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(createLinkBody, request.body ?? {}, reply);
            if (!body) return;
            const ctx = ctxOf(request);
            requireWriter(ctx);
            const mt = await loadMeetingType(ctx.workspaceId, body.meeting_type_id);
            if (!isAdminRole(ctx.role) && mt.host_user_id !== ctx.userId) throw forbidden("You can only create links for meeting types you host");
            const link = await createBookingLink(ctx.workspaceId, { meetingTypeId: body.meeting_type_id, leadId: body.lead_id, attendeeEmail: body.attendee_email ?? null, expiresInHours: body.expires_in_hours, maxUses: body.max_uses, actor: actorOf(request) });
            return reply.code(201).send({ success: true, link });
        }));
        api.delete("/api/v1/booking/links/:id", handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            requireWriter(ctx);
            await revokeBookingLink(ctx.workspaceId, request.params.id);
            return reply.send({ success: true });
        }));
    });
};

export default bookingRoutes;
