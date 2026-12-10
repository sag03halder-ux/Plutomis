/**
 * Authenticated compliance routes for the email channel. Registered from routes/email-accounts/index.ts AFTER its authenticate and
 * workspace-guard hooks, so they inherit both (this plugin adds no hooks of its own).
 *
 *   GET  /api/v1/email-accounts/:id/dns-check?selector=&refresh=1   SPF / DMARC / DKIM of the mailbox's sending domain (read only, cached for hours)
 *   GET  /api/v1/email-accounts/:id/deliverability                  bounce rate, paused state and why
 *   GET  /api/v1/email-suppressions?channel=&include_lifted=1       the workspace's suppression list (owner or admin)
 *   POST /api/v1/email-suppressions                                 { identifier, channel?, note? } add an address by hand (owner or admin)
 *   POST /api/v1/email-suppressions/lift                            { identifier, channel?, note, email_account_id? } release one (owner or admin, note required)
 *
 * Only an owner or admin sees or changes the suppression list. A lift releases only a hard bounce or a manual entry: an unsubscribe, a withdrawal,
 * a stop request, abuse or a complaint is the contact's decision and only the contact's own new consent (a re-subscribe) undoes it, so the lift
 * answers 409 for those. Every lift keeps the row, appends a `granted` consent row marked as an admin release and writes a consent.changed event.
 * The DNS check is limited to 10 requests a minute per workspace (a forced refresh to once per domain per 10 minutes, see the service).
 */
import { queryOne } from "@plutomis/db";
import { createHash } from "node:crypto";
import { z } from "zod";
import { notFoundBody } from "../../lib/tenant-references.js";
import { adminLift, ConsentError, CONSENT_CHANNELS, listChannelSuppressions, recordConsent } from "../../services/consent.service.js";
import { mailboxDeliverability } from "../../services/email-bounce.service.js";
import { checkEmailDns, DnsCheckInputError, sendingDomainCheck } from "../../services/email-dns-check.service.js";

const addBody = z.object({ identifier: z.string().min(3).max(255), channel: z.enum(CONSENT_CHANNELS).default("email"), note: z.string().max(300).optional() });
const liftBody = z.object({ identifier: z.string().min(3).max(255), channel: z.enum(CONSENT_CHANNELS).default("email"), note: z.string().trim().min(3, "A note saying why is required").max(300), email_account_id: z.string().min(1).max(64).optional() });

const forbidden = (reply: any, message: string) => reply.code(403).send({ success: false, error: { code: "forbidden", message } });
const isAdmin = (request: any) => request.workspace?.role === "owner" || request.workspace?.role === "admin";

/** Fixed-window counter: Redis when the server has it (shared across instances), else this process's memory. True while under the limit. */
const memoryWindows = new Map<string, { n: number; resetAt: number }>();
export async function underLimit(redis: any, key: string, max: number, windowSec: number, now = Date.now()): Promise<boolean> {
    if (redis && typeof redis.incr === "function") {
        try {
            const k = `rl:${key}`;
            const n = await redis.incr(k);
            // set the expiry whenever the key has none (a failed expire on the first call must not leave a counter that never resets)
            if (n === 1 || (typeof redis.ttl === "function" && (await redis.ttl(k)) < 0)) await redis.expire(k, windowSec);
            return n <= max;
        } catch {
            /* Redis hiccup: fall back to this process's counter instead of failing the request */
        }
    }
    const w = memoryWindows.get(key);
    if (!w || w.resetAt <= now) {
        if (memoryWindows.size > 5000) memoryWindows.clear();
        memoryWindows.set(key, { n: 1, resetAt: now + windowSec * 1000 });
        return true;
    }
    w.n += 1;
    return w.n <= max;
}
export const resetMemoryWindows = () => memoryWindows.clear();

const emailComplianceRoutes = async (fastify: any) => {
    const ownedAccount = async (id: string, workspaceId: string) =>
        (await queryOne(`SELECT id, email_address, settings_json FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId])) as any;

    fastify.get("/api/v1/email-accounts/:id/dns-check", async (request: any, reply: any) => {
        const account = await ownedAccount(request.params.id, request.workspace.id);
        if (!account) return reply.code(404).send(notFoundBody("email account"));
        const { domain, error: domainError } = sendingDomainCheck(account);
        if (!domain) return domainError ? reply.code(400).send({ success: false, error: domainError }) : reply.code(422).send({ success: false, error: "This mailbox has no usable sending domain" });
        if (!(await underLimit(fastify.redis, `dns-check:${request.workspace.id}`, 10, 60))) return reply.code(429).send({ success: false, error: "Too many DNS checks, try again in a minute" });
        try {
            const q = request.query ?? {};
            const report = await checkEmailDns(domain, { selector: q.selector, refresh: q.refresh === "1" || q.refresh === "true" });
            return reply.send({ success: true, data: report });
        } catch (err) {
            if (err instanceof DnsCheckInputError) return reply.code(400).send({ success: false, error: err.message });
            throw err;
        }
    });

    fastify.get("/api/v1/email-accounts/:id/deliverability", async (request: any, reply: any) => {
        const out = await mailboxDeliverability(request.workspace.id, request.params.id);
        if (!out) return reply.code(404).send(notFoundBody("email account"));
        return reply.send({ success: true, data: out });
    });

    fastify.get("/api/v1/email-suppressions", async (request: any, reply: any) => {
        if (!isAdmin(request)) return forbidden(reply, "Only an owner or admin can see the suppression list");
        const q = request.query ?? {};
        const rows = await listChannelSuppressions(request.workspace.id, { channel: q.channel ? String(q.channel) : undefined, includeLifted: q.include_lifted === "1", limit: Number(q.limit) || 100 });
        return reply.send({ success: true, data: rows });
    });

    fastify.post("/api/v1/email-suppressions", async (request: any, reply: any) => {
        if (!isAdmin(request)) return forbidden(reply, "Only an owner or admin can add to the suppression list");
        const body = addBody.parse(request.body ?? {});
        try {
            const res = await recordConsent({
                workspaceId: request.workspace.id, channel: body.channel, identifier: body.identifier, status: "withdrawn", legalBasis: "unknown",
                source: "manual", sourceRef: createHash("sha256").update(`${request.auth?.userId ?? "user"}|${body.channel}|${body.identifier.toLowerCase()}|${new Date().toISOString().slice(0, 10)}`).digest("hex").slice(0, 40),
                suppressionReason: "manual", evidence: { note: body.note ?? null }, actor: { type: "user", id: request.auth?.userId ?? null }, log: fastify.log,
            });
            return reply.code(201).send({ success: true, data: { identifier: res.identifier, suppressed: res.suppressed } });
        } catch (err) {
            if (err instanceof ConsentError) return reply.code(400).send({ success: false, error: err.message });
            throw err;
        }
    });

    fastify.post("/api/v1/email-suppressions/lift", async (request: any, reply: any) => {
        if (!isAdmin(request)) return forbidden(reply, "Only an owner or admin can lift a suppression");
        const parsed = liftBody.safeParse(request.body ?? {});
        if (!parsed.success) return reply.code(400).send({ success: false, error: parsed.error.issues[0]?.message ?? "Invalid request" });
        const body = parsed.data;
        // the mailbox the event is attached to when no lead has the address; it must belong to this workspace
        if (body.email_account_id && !(await ownedAccount(body.email_account_id, request.workspace.id))) return reply.code(404).send(notFoundBody("email account"));
        try {
            const res = await adminLift({
                workspaceId: request.workspace.id, channel: body.channel, identifier: body.identifier, userId: request.auth?.userId ?? "",
                note: body.note, source: "admin_lift", emailAccountId: body.email_account_id ?? null, log: fastify.log,
            });
            if (res.status === "not_found") return reply.code(404).send(notFoundBody("suppression"));
            if (res.status === "refused") {
                return reply.code(409).send({ success: false, error: { code: "contact_decision", message: `This address is suppressed because of a ${res.reason.replace("_", " ")}. Only the contact can undo that, with a new opt-in.` } });
            }
            return reply.send({ success: true, data: { released_reason: res.reason } });
        } catch (err) {
            if (err instanceof ConsentError) return reply.code(400).send({ success: false, error: err.message });
            throw err;
        }
    });
};
export default emailComplianceRoutes;
