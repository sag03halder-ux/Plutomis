/**
 * The Plutomis browser extension's tools (EXTENSION_LINKEDIN, off by default: then EVERY route here answers 404 and nothing else changes).
 *
 * Authentication: `Authorization: Bearer gpmn_...`, the device token of a paired browser (services/meeting-notes/devices.service.ts), which
 * must also hold the "tools" scope (pairing with scopes:["tools"] while the flag is on). Not paired, revoked, lost access or viewer: 401.
 * Paired before, without the scope: 403 tools_not_allowed (the extension then asks the person to pair again).
 *
 *   GET  /api/v1/extension/features                  what the panel may show, the workspace and the person's booking page path
 *   POST /api/v1/extension/device/revoke             the extension forgets this browser's token (any scope)
 *   GET  /api/v1/extension/linkedin/accounts         the person's LinkedIn accounts here and whether they need a reconnect
 *   POST /api/v1/extension/linkedin/connect          { access_token, premium_token?, user_agent?, linkedin_account_id? }  cookie connect or reconnect
 *   POST /api/v1/extension/linkedin/checkpoint       { pending_id, code? | check:true }
 *   GET  /api/v1/extension/people/lookup?url=        is this LinkedIn profile a lead here
 *   GET  /api/v1/extension/lists   GET /api/v1/extension/campaigns
 *   POST /api/v1/extension/people/add-to-list        { url, lead_sheet_id | new_list_name }
 *   POST /api/v1/extension/people/:leadId/campaign   { campaign_id }   draft or paused campaigns only: nothing is sent
 *   POST /api/v1/extension/people/:leadId/notes      { text }
 *   POST /api/v1/extension/tasks                     { title, due_date?, url?, lead_id? }
 *   POST /api/v1/extension/pages/save                { url, lead_sheet_id | new_list_name, target_count?, linkedin_account_id? }
 *
 * THE LINKEDIN SESSION COOKIE: only /linkedin/connect receives it. The handler takes it out of the body, drops the body, passes it to the
 * service, and answers with fixed messages; nothing here logs a body. The server's log redaction also covers the field names.
 */
import { requestIp } from "../../lib/geo.js";
import { createHash } from "node:crypto";
import { queryOne } from "@plutomis/db";
import { authenticateToolsDevice, extensionToolsEnabled, revokeOwnDevice, TOOLS_SCOPE, type ToolsAuth } from "../../services/extension/device-scope.service.js";
import { ExtensionError } from "../../services/extension/errors.js";
import { connectLinkedIn, defaultConnectDeps, listLinkedInAccounts, solveCheckpoint, validateConnectInput, type ConnectDeps } from "../../services/extension/linkedin-connect.service.js";
import { addLeadNote, addLeadToCampaign, addPersonToList, createExtensionTask, listCampaigns, listLists, lookupPerson, ownBookingPath } from "../../services/extension/people.service.js";
import { defaultImporters, savePage, type PageImporters } from "../../services/extension/page-save.service.js";
import { SAVABLE_KINDS } from "../../lib/linkedin-page.js";
import { scrubSecrets } from "../../services/extension/unipile-accounts.js";

/** connectPerMinute: the per-browser limit of connect attempts (6 a minute; tests raise it to run many cases with one paired browser). */
export type ExtensionRouteOptions = { connectDeps?: () => ConnectDeps; importers?: () => PageImporters; connectPerMinute?: number };

const NOT_FOUND = { success: false, error: { code: "not_found", message: "Not found" } };
const hashKey = (v: unknown) => createHash("sha256").update(String(v ?? "")).digest("hex").slice(0, 24);
const limited = (max: number, prefix: string, minutes = 1) => ({ config: { rateLimit: { max, timeWindow: minutes * 60 * 1000, keyGenerator: (req: any) => `${prefix}:${hashKey(req.headers.authorization || requestIp(req))}` } } });

const send = (reply: any, err: ExtensionError) => reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
    try {
        return await fn(request, reply);
    } catch (err: any) {
        if (err instanceof ExtensionError) return send(reply, err);
        throw err;
    }
};
const auth = (request: any): ToolsAuth => request.extensionDevice;

const extensionRoutes = async (fastify: any, opts: ExtensionRouteOptions = {}) => {
    const connectDeps = opts.connectDeps ?? defaultConnectDeps;
    const importers = opts.importers ?? defaultImporters;

    await fastify.register(async (ext: any) => {
        // flag first: with EXTENSION_LINKEDIN off these routes do not exist as far as anyone can tell
        ext.addHook("onRequest", async (_request: any, reply: any) => {
            if (!extensionToolsEnabled()) return reply.code(404).send(NOT_FOUND);
        });
        ext.addHook("preHandler", async (request: any, reply: any) => {
            const device = await authenticateToolsDevice(request.headers.authorization);
            if (!device) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "This browser is not paired or was unpaired. Pair it again from Plutomis." } });
            request.extensionDevice = device;
            if (request.routeOptions?.config?.anyScope) return;
            if (!device.scopes.includes(TOOLS_SCOPE)) {
                return reply.code(403).send({ success: false, error: { code: "tools_not_allowed", message: "This browser was paired for meeting notes only. Pair it again with a new code to use the LinkedIn and task tools." } });
            }
        });

        ext.get("/api/v1/extension/features", limited(60, "ext"), handle(async (request: any, reply: any) => {
            const a = auth(request);
            const ws = await queryOne<any>(`SELECT name FROM workspaces WHERE id = ?`, [a.workspaceId]);
            return reply.header("cache-control", "no-store").send({
                success: true,
                features: { linkedin_connect: true, people_panel: true, save_pages: true, tasks: true },
                save_kinds: SAVABLE_KINDS,
                workspace: { id: a.workspaceId, name: ws?.name ?? null },
                role: a.role,
                booking_path: await ownBookingPath(a),
            });
        }));

        ext.post("/api/v1/extension/device/revoke", { config: { anyScope: true, ...limited(10, "ext-revoke").config } }, handle(async (request: any, reply: any) => {
            await revokeOwnDevice(auth(request));
            return reply.send({ success: true });
        }));

        ext.get("/api/v1/extension/linkedin/accounts", limited(30, "ext-li"), handle(async (request: any, reply: any) =>
            reply.header("cache-control", "no-store").send({ success: true, accounts: await listLinkedInAccounts(auth(request), connectDeps()) })));

        ext.post("/api/v1/extension/linkedin/connect", limited(opts.connectPerMinute ?? 6, "ext-li-connect"), async (request: any, reply: any) => {
            // the cookie lives only in `input` from here on; the parsed body is dropped so no later hook or error report can see it
            const raw = request.body;
            request.body = undefined;
            let secrets: (string | null | undefined)[] = [];
            try {
                const input = validateConnectInput(raw);
                secrets = [input.accessToken, input.premiumToken];
                const out = await connectLinkedIn(auth(request), input, connectDeps());
                return reply.header("cache-control", "no-store").send({ success: true, ...out });
            } catch (err: any) {
                if (err instanceof ExtensionError) return send(reply, err);
                request.log.error({ msg: scrubSecrets(String(err?.message ?? err), secrets).slice(0, 300) }, "[EXTENSION] LinkedIn connect failed");
                return reply.code(500).send({ success: false, error: { code: "server_error", message: "Something went wrong while connecting LinkedIn. Try again." } });
            }
        });

        ext.post("/api/v1/extension/linkedin/checkpoint", limited(Math.max(10, opts.connectPerMinute ?? 10), "ext-li-cp"), handle(async (request: any, reply: any) =>
            reply.header("cache-control", "no-store").send({ success: true, ...(await solveCheckpoint(auth(request), request.body ?? {}, connectDeps())) })));

        ext.get("/api/v1/extension/people/lookup", limited(120, "ext-people"), handle(async (request: any, reply: any) =>
            reply.header("cache-control", "no-store").send({ success: true, ...(await lookupPerson(auth(request), request.query?.url)) })));

        ext.get("/api/v1/extension/lists", limited(60, "ext"), handle(async (request: any, reply: any) => reply.send({ success: true, lists: await listLists(auth(request)) })));
        ext.get("/api/v1/extension/campaigns", limited(60, "ext"), handle(async (request: any, reply: any) => reply.send({ success: true, campaigns: await listCampaigns(auth(request)) })));

        ext.post("/api/v1/extension/people/add-to-list", limited(30, "ext-write"), handle(async (request: any, reply: any) => reply.send({ success: true, ...(await addPersonToList(auth(request), request.body ?? {})) })));
        ext.post("/api/v1/extension/people/:leadId/campaign", limited(30, "ext-write"), handle(async (request: any, reply: any) =>
            reply.send({ success: true, ...(await addLeadToCampaign(auth(request), request.params.leadId, request.body?.campaign_id)) })));
        ext.post("/api/v1/extension/people/:leadId/notes", limited(30, "ext-write"), handle(async (request: any, reply: any) =>
            reply.send({ success: true, ...(await addLeadNote(auth(request), request.params.leadId, request.body?.text)) })));
        ext.post("/api/v1/extension/tasks", limited(30, "ext-write"), handle(async (request: any, reply: any) => reply.code(201).send({ success: true, task: await createExtensionTask(auth(request), request.body ?? {}) })));
        ext.post("/api/v1/extension/pages/save", limited(10, "ext-save", 10), handle(async (request: any, reply: any) =>
            reply.send({ success: true, ...(await savePage(auth(request), request.body ?? {}, importers(), request.log)) })));
    });
};

export default extensionRoutes;
