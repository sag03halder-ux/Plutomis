/**
 * Meeting notes API (migration 64). Errors are `{ success:false, error:{ code, message } }`; a 402 `minutes_cap_reached` carries
 * used_minutes and cap_minutes; validation errors add `violations[]`. Missing, foreign and hidden ids are the same 404.
 *
 * Public (no login, strict rate limit):
 *   POST /api/v1/meeting-notes/pairing/exchange        { code, device_label? } -> { device_id, device_token, workspace:{id,name}, role }
 * Device routes (Authorization: Bearer gpmn_...; a revoked token, or a person who lost access, gets 401). Scope: create sessions, upload
 * chunks, list the owner's meetings around now. Nothing else.
 *   GET    /api/v1/meeting-notes/device/me             { workspace, user_id, usage:{ used_minutes, cap_minutes }, consent_notice }
 *   GET    /api/v1/meeting-notes/device/meetings       { meetings:[{ booking_id, attendee_name, starts_at, ends_at, lead_id }] }
 *   GET    /api/v1/meeting-notes/device/meetings?calendar=1   adds calendar meetings { kind:"calendar", event_ref, title, starts_at, ends_at, meeting_key, can_record_now, opens_at, closes_at } and calendar_status (ok | not_connected | needs_reconnect | no_event_access | unavailable | off)
 *   POST   /api/v1/meeting-notes/device/consent        { version } records that the person accepted the recording notice (required before a session)
 *   POST   /api/v1/meeting-notes/device/sessions       { client_session_id, booking_id | other_recording | calendar_event_ref (+ record_mode click|auto), meeting_url?, title?, started_at?, channels? } -> { session }; 422 booking_required | consent_required | outside_booking_window | meeting_mismatch | booking_not_active
 *   GET    /api/v1/meeting-notes/device/sessions/:id   { session } (received chunk indexes per channel, for resume)
 *   PUT    /api/v1/meeting-notes/device/sessions/:id/chunks/:index?channel=mix|you|them&start_ms=&duration_ms=
 *          body: the WebM bytes; header X-Chunk-Sha256: hex digest. 200 { index, channel, duplicate }, 409 chunk_conflict, 422 checksum_mismatch
 *   POST   /api/v1/meeting-notes/device/sessions/:id/finalize   { total_chunks:{ you?:n, them?:n, mix?:n }, ended_at? } -> 202 { state }; 409 missing_chunks lists what is missing
 *   DELETE /api/v1/meeting-notes/device/sessions/:id   cancel (audio and row removed)
 * Logged-in routes (workspace from x-workspace-id; viewers read, members write their own, admins everything):
 *   POST   /api/v1/meeting-notes/pairing/start        -> { code:"ABCD-EFGH", expires_at, ttl_seconds }
 *   GET    /api/v1/meeting-notes/devices              DELETE /api/v1/meeting-notes/devices/:id
 *   GET/PUT /api/v1/meeting-notes/settings            { settings:{ monthly_minutes_cap, retention_days, allow_other_recordings, allow_auto_record }, usage }  (PUT: admin)
 *   GET    /api/v1/meeting-notes/calendar-status      { calendar_status }
 *   GET    /api/v1/meeting-notes/notes?q&lead_id&booking_id&state&from&to&mine&limit&cursor   -> { notes, next_cursor }
 *   POST   /api/v1/meeting-notes/consent               { version } (same as the device route, from the app)
 *   POST   /api/v1/meeting-notes/notes/upload?booking_id=(required)|other=true (admin, when the workspace allows it)&title&started_at   multipart, one file (webm, mp3, m4a, mp4, wav) -> 202 { id, state }
 *   GET    /api/v1/meeting-notes/notes/:id            -> { note, summary, transcript }
 *   PATCH  /api/v1/meeting-notes/notes/:id            { title?, booking_id?, lead_id? } -> { note }
 *   DELETE /api/v1/meeting-notes/notes/:id
 *   POST   /api/v1/meeting-notes/notes/:id/retry      POST /api/v1/meeting-notes/notes/:id/summary/regenerate
 * Next actions (the AI proposes, a person decides; nothing runs without that, except tasks when the workspace set them to automatic):
 *   GET    /api/v1/meeting-notes/notes/:id/actions                      { state, generated_at, can_regenerate, settings, actions:[Action] }
 *   POST   /api/v1/meeting-notes/notes/:id/actions/generate             202 same shape (rate limited per note: 429 too_soon | generation_limit)
 *   POST   /api/v1/meeting-notes/notes/:id/actions/:aid/approve         { edits?, confirm_flags? } -> { action }; 409 flags_unconfirmed { flags } | in_progress | skipped, 422 refusals (email_not_confirmed, slot_required, no_email_account, ...)
 *   POST   /api/v1/meeting-notes/notes/:id/actions/:aid/skip            -> { action }
 *   POST   /api/v1/meeting-notes/notes/:id/actions/:aid/undo            -> { action } (the same ledger the Agent uses)
 *   POST   /api/v1/meeting-notes/notes/:id/actions/:aid/slots           -> { action } with new offered times (next meeting cards)
 *   POST   /api/v1/meeting-notes/notes/:id/actions/approve-internal     { executed, failed, skipped_not_internal, ...list } (tasks, CRM notes and memories only)
 *   GET    /api/v1/meeting-notes/actions?lead_id|person_id|deal_id      { pending, actions:[Action + note_title] }
 *   GET    /api/v1/meeting-notes/doc-targets?q                          { docs:[{ id, title }] }
 *   GET/PUT /api/v1/meeting-notes/settings                              also carries actions:{ task|followup_message|quotation|next_meeting|crm_update|sop_update|knowledge_item|memory: off|suggest (task also auto) }
 */
import { requestIp } from "../../lib/geo.js";
import { createHash } from "node:crypto";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations, violationBody } from "../../lib/limits-zod.js";
import { CHANNELS, CONSENT_VERSION, buildDisclosure, transcriptionServiceName, consentBody, consentNotice, createSessionBody, finalizeBody, listNotesQuery, pairingExchangeBody, patchNoteBody, settingsBody } from "../../lib/meeting-notes.js";
import { MeetingNotesError, forbidden, invalid } from "../../services/meeting-notes/errors.js";
import { grantRequestedScopes } from "../../services/extension/device-scope.service.js";
import { authenticateDevice, exchangePairing, listDevices, revokeDevice, startPairing, type Ctx, type DeviceAuth } from "../../services/meeting-notes/devices.service.js";
import { createSession, deleteSession, finalizeSession, getSession, ingestUpload, putChunk } from "../../services/meeting-notes/sessions.service.js";
import { bookedMeetKeys, deleteNote, getNote, listNotes, nearbyMeetings, patchNote, regenerateSummary, retryNote } from "../../services/meeting-notes/notes.service.js";
import { acceptConsent, getSettings, hasConsent, putSettings, usageSummary } from "../../services/meeting-notes/settings.service.js";
import { isAdminRole } from "../../services/meeting-notes/access.js";
import { maxUploadBytes } from "../../services/meeting-notes/config.js";
import { MN_LIMITS } from "../../lib/meeting-notes.js";
import { actionSettingsBody, actionsForQuery, approveBody } from "../../lib/meeting-note-actions.js";
import { actionsForRecord, listNoteActions, requestGeneration } from "../../services/meeting-notes/actions/view.js";
import { approveAction, approveInternal, refreshSlots, skipAction, undoNoteAction } from "../../services/meeting-notes/actions/execute.js";
import { calendarMeetingsFor } from "../../services/meeting-notes/calendar-meetings.service.js";
import { AUTO_WINDOW } from "../../lib/meeting-calendar.js";
import { query, queryOne } from "@plutomis/db";

export const CONSENT_NOTICE = consentNotice;

const settingsWithActions = settingsBody.extend({ actions: actionSettingsBody.optional() });

const ctxOf = (request: any): Ctx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });

function sendError(reply: any, err: MeetingNotesError) {
    if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
    return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
}
const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
    try {
        return await fn(request, reply);
    } catch (err: any) {
        if (err instanceof MeetingNotesError) return sendError(reply, err);
        if (err?.code === "FST_REQ_FILE_TOO_LARGE") return sendError(reply, new MeetingNotesError(413, "file_too_large", "This file is too large"));
        throw err;
    }
};

const hashKey = (v: unknown) => createHash("sha256").update(String(v ?? "")).digest("hex").slice(0, 24);
const limited = (max: number, prefix: string) => ({ config: { rateLimit: { max, timeWindow: 60 * 1000, keyGenerator: (req: any) => `${prefix}:${hashKey(req.headers.authorization || req.headers.cookie || requestIp(req))}` } } });

const meetingNotesRoutes = async (fastify: any) => {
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
    // Chunks are raw WebM bytes. (application/octet-stream is registered for the whole server; this adds the audio type.)
    if (!fastify.hasContentTypeParser("audio/webm")) fastify.addContentTypeParser("audio/webm", { parseAs: "buffer", bodyLimit: MN_LIMITS.maxChunkBytes + 1024 }, (_r: any, body: any, done: any) => done(null, body));

    // ---- public ------------------------------------------------------------------------------------------------------
    await fastify.register(async (pub: any) => {
        pub.post("/api/v1/meeting-notes/pairing/exchange", { config: { rateLimit: { max: 10, timeWindow: 60 * 1000 } } }, handle(async (request: any, reply: any) => {
            const body = parseWithViolations(pairingExchangeBody, request.body ?? {}, reply);
            if (!body) return;
            const out = await exchangePairing({ code: body.code, deviceLabel: body.device_label });
            const scopes = await grantRequestedScopes(out.device_id, body.scopes, request.log);
            return reply.header("cache-control", "no-store").send({ success: true, ...out, scopes });
        }));
    });

    // ---- device routes (extension) -------------------------------------------------------------------------------------
    await fastify.register(async (dev: any) => {
        dev.addHook("preHandler", async (request: any, reply: any) => {
            const device = await authenticateDevice(request.headers.authorization);
            if (!device) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "This device is not paired or was revoked. Pair it again from Plutomis." } });
            request.device = device;
        });
        const d = (request: any): DeviceAuth => request.device;

        dev.get("/api/v1/meeting-notes/device/me", limited(60, "mn-dev"), handle(async (request: any, reply: any) => {
            const ws = await queryOne<any>(`SELECT name FROM workspaces WHERE id = ?`, [d(request).workspaceId]);
            // an owner or admin may record a call that is not booked in Plutomis when the workspace switched that on (the same rule as uploads)
            const otherRecordings = (d(request).role === "owner" || d(request).role === "admin") && (await getSettings(d(request).workspaceId)).allow_other_recordings === true;
            // automatic recording of calendar meetings: the workspace switch, and never for a viewer
            const autoSwitch = (await getSettings(d(request).workspaceId)).allow_auto_record === true;
            const autoRecord = { allowed: autoSwitch && d(request).role !== "viewer", workspace_switch: autoSwitch, window: { before_min: AUTO_WINDOW.beforeMin, after_min: AUTO_WINDOW.afterMin } };
            return reply.send({ success: true, workspace: { id: d(request).workspaceId, name: ws?.name ?? null }, user_id: d(request).userId, other_recordings: otherRecordings, auto_record: autoRecord, usage: await usageSummary(d(request).workspaceId), consent_notice: CONSENT_NOTICE, disclosure: buildDisclosure(), audio_service: transcriptionServiceName(), consent: { version: CONSENT_VERSION, accepted: await hasConsent(d(request).workspaceId, d(request).userId) } });
        }));
        dev.post("/api/v1/meeting-notes/device/consent", limited(20, "mn-dev"), handle(async (request: any, reply: any) => {
            const body = parseWithViolations(consentBody, request.body ?? {}, reply);
            if (!body) return;
            if (body.version !== CONSENT_VERSION) throw new MeetingNotesError(409, "consent_version", "The notice was updated. Reload it and accept again.", { data: { version: CONSENT_VERSION } });
            await acceptConsent(d(request).workspaceId, d(request).userId, d(request).deviceId);
            return reply.send({ success: true, consent: { version: CONSENT_VERSION, accepted: true } });
        }));
        dev.get("/api/v1/meeting-notes/device/meetings", limited(60, "mn-dev"), handle(async (request: any, reply: any) => {
            const bookings = await nearbyMeetings(d(request).workspaceId, d(request).userId, d(request).role);
            // calendar meetings only for a client that asks (?calendar=1) and only when the workspace allows automatic recording: an older extension keeps getting bookings only
            if (request.query?.calendar !== "1") return reply.send({ success: true, meetings: bookings });
            const allowed = (await getSettings(d(request).workspaceId)).allow_auto_record === true && d(request).role !== "viewer";
            if (!allowed) return reply.send({ success: true, meetings: bookings.map((b) => ({ kind: "booking", ...b })), calendar_status: "off" });
            const lookup = await calendarMeetingsFor(d(request).workspaceId, d(request).userId, { bookedKeys: await bookedMeetKeys(d(request).workspaceId, d(request).userId) });
            return reply.send({ success: true, meetings: [...bookings.map((b) => ({ kind: "booking", ...b })), ...lookup.meetings], calendar_status: lookup.status });
        }));
        dev.post("/api/v1/meeting-notes/device/sessions", limited(30, "mn-dev"), handle(async (request: any, reply: any) => {
            const body = parseWithViolations(createSessionBody, request.body ?? {}, reply);
            if (!body) return;
            const { created, session } = await createSession(d(request), body);
            return reply.code(created ? 201 : 200).send({ success: true, session });
        }));
        dev.get("/api/v1/meeting-notes/device/sessions/:id", limited(120, "mn-dev"), handle(async (request: any, reply: any) => reply.send({ success: true, session: await getSession(d(request), request.params.id) })));
        dev.put("/api/v1/meeting-notes/device/sessions/:id/chunks/:index", { bodyLimit: MN_LIMITS.maxChunkBytes + 1024, ...limited(180, "mn-dev") }, handle(async (request: any, reply: any) => {
            const q = request.query ?? {};
            const channel = typeof q.channel === "string" ? q.channel : "mix";
            if (!(CHANNELS as readonly string[]).includes(channel)) throw invalid("channel", "channel must be mix, you or them");
            if (!Buffer.isBuffer(request.body)) throw invalid("body", "send the chunk bytes as the request body (Content-Type audio/webm)");
            const header = request.headers["x-chunk-sha256"];
            const out = await putChunk(d(request), request.params.id, {
                channel: channel as any,
                idx: Number(request.params.index),
                bytes: request.body,
                sha256: typeof header === "string" ? header : null,
                startMs: Number(q.start_ms ?? 0),
                durationMs: Number(q.duration_ms ?? 0),
            });
            return reply.send({ success: true, ...out });
        }));
        dev.post("/api/v1/meeting-notes/device/sessions/:id/finalize", limited(30, "mn-dev"), handle(async (request: any, reply: any) => {
            const body = parseWithViolations(finalizeBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(202).send({ success: true, ...(await finalizeSession(d(request), request.params.id, body as any)) });
        }));
        dev.delete("/api/v1/meeting-notes/device/sessions/:id", limited(30, "mn-dev"), handle(async (request: any, reply: any) => {
            await deleteSession(d(request), request.params.id);
            return reply.send({ success: true });
        }));
    });

    // ---- logged-in routes ------------------------------------------------------------------------------------------
    await fastify.register(async (api: any) => {
        api.addHook("preHandler", fastify.authenticate);
        api.addHook("preHandler", verifyWorkspaceAccess);
        hideForeignReferencesOnRoutes(api);

        api.post("/api/v1/meeting-notes/pairing/start", limited(8, "mn-pair"), handle(async (request: any, reply: any) => reply.send({ success: true, ...(await startPairing(ctxOf(request))) })));
        api.get("/api/v1/meeting-notes/devices", handle(async (request: any, reply: any) => reply.send({ success: true, devices: await listDevices(ctxOf(request)) })));
        api.delete("/api/v1/meeting-notes/devices/:id", handle(async (request: any, reply: any) => {
            await revokeDevice(ctxOf(request), request.params.id);
            return reply.send({ success: true });
        }));

        api.post("/api/v1/meeting-notes/consent", handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            if (ctx.role === "viewer") throw forbidden("Viewers cannot record");
            const body = parseWithViolations(consentBody, request.body ?? {}, reply);
            if (!body) return;
            if (body.version !== CONSENT_VERSION) throw new MeetingNotesError(409, "consent_version", "The notice was updated. Reload it and accept again.", { data: { version: CONSENT_VERSION } });
            await acceptConsent(ctx.workspaceId, ctx.userId);
            return reply.send({ success: true, consent: { version: CONSENT_VERSION, accepted: true } });
        }));
        api.get("/api/v1/meeting-notes/settings", handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            return reply.send({ success: true, settings: await getSettings(ctx.workspaceId), usage: await usageSummary(ctx.workspaceId), consent_notice: CONSENT_NOTICE, disclosure: buildDisclosure(), audio_service: transcriptionServiceName(), consent: { version: CONSENT_VERSION, accepted: await hasConsent(ctx.workspaceId, ctx.userId) }, max_upload_mb: Math.floor(maxUploadBytes() / 1024 / 1024), can_manage: isAdminRole(ctx.role) });
        }));
        api.put("/api/v1/meeting-notes/settings", handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            if (!isAdminRole(ctx.role)) throw forbidden("Only an admin can change the meeting notes settings");
            const body = parseWithViolations(settingsWithActions, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, settings: await putSettings(ctx.workspaceId, ctx.userId, body), usage: await usageSummary(ctx.workspaceId) });
        }));

        // can Plutomis read this person's Google Calendar for automatic recording? (Settings page; one cached Google call at most per minute)
        api.get("/api/v1/meeting-notes/calendar-status", limited(30, "mn-cal"), handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            const lookup = await calendarMeetingsFor(ctx.workspaceId, ctx.userId);
            return reply.send({ success: true, calendar_status: lookup.status });
        }));

        api.get("/api/v1/meeting-notes/notes", handle(async (request: any, reply: any) => {
            const q = parseWithViolations(listNotesQuery, request.query ?? {}, reply);
            if (!q) return;
            return reply.send({ success: true, ...(await listNotes(ctxOf(request), q)) });
        }));
        api.post("/api/v1/meeting-notes/notes/upload", { ...limited(10, "mn-upload"), bodyLimit: maxUploadBytes() + 1024 * 1024 }, handle(async (request: any, reply: any) => {
            if (!request.isMultipart?.()) throw new MeetingNotesError(415, "unsupported_type", "Send the file as multipart/form-data");
            const q = request.query ?? {};
            const part = await request.file({ limits: { fileSize: maxUploadBytes() + 1, files: 1, fields: 0 } });
            if (!part) throw invalid("file", "No file in the request");
            const out = await ingestUpload(ctxOf(request), { stream: part.file, title: typeof q.title === "string" ? q.title.slice(0, 255) : null, other_recording: q.other === "true", booking_id: typeof q.booking_id === "string" ? q.booking_id : null, lead_id: typeof q.lead_id === "string" ? q.lead_id : null, started_at: typeof q.started_at === "string" && !Number.isNaN(Date.parse(q.started_at)) ? q.started_at : null });
            return reply.code(202).send({ success: true, ...out });
        }));
        api.get("/api/v1/meeting-notes/notes/:id", handle(async (request: any, reply: any) => reply.send({ success: true, ...(await getNote(ctxOf(request), request.params.id)) })));
        api.patch("/api/v1/meeting-notes/notes/:id", handle(async (request: any, reply: any) => {
            const body = parseWithViolations(patchNoteBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, note: await patchNote(ctxOf(request), request.params.id, body) });
        }));
        api.delete("/api/v1/meeting-notes/notes/:id", handle(async (request: any, reply: any) => {
            await deleteNote(ctxOf(request), request.params.id);
            return reply.send({ success: true });
        }));
        api.post("/api/v1/meeting-notes/notes/:id/retry", handle(async (request: any, reply: any) => reply.code(202).send({ success: true, note: await retryNote(ctxOf(request), request.params.id) })));
        api.post("/api/v1/meeting-notes/notes/:id/summary/regenerate", handle(async (request: any, reply: any) => reply.code(202).send({ success: true, note: await regenerateSummary(ctxOf(request), request.params.id) })));

        // ---- next actions (migration 65): proposals the person approves, edits or skips ------------------------------------
        api.get("/api/v1/meeting-notes/notes/:id/actions", handle(async (request: any, reply: any) => reply.send({ success: true, ...(await listNoteActions(ctxOf(request), request.params.id)) })));
        api.post("/api/v1/meeting-notes/notes/:id/actions/generate", limited(20, "mn-actions"), handle(async (request: any, reply: any) => reply.code(202).send({ success: true, ...(await requestGeneration(ctxOf(request), request.params.id)) })));
        api.post("/api/v1/meeting-notes/notes/:id/actions/approve-internal", limited(20, "mn-actions"), handle(async (request: any, reply: any) => reply.send({ success: true, ...(await approveInternal(ctxOf(request), request.params.id)), ...(await listNoteActions(ctxOf(request), request.params.id)) })));
        api.post("/api/v1/meeting-notes/notes/:id/actions/:actionId/approve", limited(60, "mn-actions"), handle(async (request: any, reply: any) => {
            const body = parseWithViolations(approveBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, action: await approveAction(ctxOf(request), request.params.id, request.params.actionId, body) });
        }));
        api.post("/api/v1/meeting-notes/notes/:id/actions/:actionId/skip", handle(async (request: any, reply: any) => reply.send({ success: true, action: await skipAction(ctxOf(request), request.params.id, request.params.actionId) })));
        api.post("/api/v1/meeting-notes/notes/:id/actions/:actionId/undo", limited(30, "mn-actions"), handle(async (request: any, reply: any) => reply.send({ success: true, action: await undoNoteAction(ctxOf(request), request.params.id, request.params.actionId) })));
        api.post("/api/v1/meeting-notes/notes/:id/actions/:actionId/slots", limited(20, "mn-actions"), handle(async (request: any, reply: any) => reply.send({ success: true, action: await refreshSlots(ctxOf(request), request.params.id, request.params.actionId) })));
        // the compact list of a lead, person or deal: GET /api/v1/meeting-notes/actions?lead_id= | person_id= | deal_id=
        api.get("/api/v1/meeting-notes/actions", handle(async (request: any, reply: any) => {
            const q = parseWithViolations(actionsForQuery, request.query ?? {}, reply);
            if (!q) return;
            if ([q.lead_id, q.person_id, q.deal_id].filter(Boolean).length !== 1) throw invalid("lead_id", "Give exactly one of lead_id, person_id or deal_id");
            return reply.send({ success: true, ...(await actionsForRecord(ctxOf(request), q, q.limit)) });
        }));
        // documents a playbook suggestion can go to (the ones the person can open), for the "choose a document" step
        api.get("/api/v1/meeting-notes/doc-targets", handle(async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            const q = typeof request.query?.q === "string" ? request.query.q.trim().slice(0, 80) : "";
            const like = `%${q.replace(/[\\%_]/g, (c: string) => `\\${c}`)}%`;
            const rows = await query<any>(
                `SELECT id, title FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace' ${q ? "AND title LIKE ?" : ""} ORDER BY updated_at DESC LIMIT 15`,
                q ? [ctx.workspaceId, like] : [ctx.workspaceId],
            );
            return reply.send({ success: true, docs: rows.map((r) => ({ id: r.id, title: String(r.title || "Untitled") })) });
        }));
    });
};

export default meetingNotesRoutes;
