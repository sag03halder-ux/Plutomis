/**
 * Public API v1: /api/public/v1/*. Bearer workspace API key (see public-auth.ts), JSON in and out.
 *
 *   GET  /workspace            the workspace and key this call is made with                        read
 *   GET  /people               list (q, email, company_id, limit, cursor)                           read
 *   GET  /people/:id           one person                                                           read
 *   POST /people               create or update ("upsert") by email or LinkedIn URL                 write
 *   GET  /companies            list (q, limit, cursor)                                              read
 *   GET  /companies/:id        one company                                                          read
 *   GET  /deals                list (status, pipeline_id, person_id, company_id, limit, cursor)    read, newest first by created_at (keyset cursor)
 *   POST /deals                create                                                               write
 *
 * Every call is scoped to the key's workspace by the CRM services (they take the workspace from CrmContext, built from the key row), and an id from
 * another workspace is the same 404 as a missing one. Answers are { success: true, data } (lists add next_cursor and has_more) or
 * { success: false, error: { code, message }, request_id }. Pagination is by opaque cursor: pass back next_cursor until it is null.
 */
import { z } from "zod";
import { queryOne } from "@plutomis/db";
import { MCP_SCOPE_READ, MCP_SCOPE_WRITE } from "../../auth/mcp-oauth.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { publicApiEnabled, scopeNames } from "../../lib/public-api-keys.js";
import { CrmError, type CrmContext } from "../../services/crm/common.js";
import * as people from "../../services/crm/people.service.js";
import * as deals from "../../services/crm/deals.service.js";
import { findPersonIdByEmail, upsertPublicPerson } from "../../services/public-api/people-upsert.js";
import { PublicApiError } from "../../services/public-api/errors.js";
import { makePublicApiAuth, publicError } from "./public-auth.js";

const id = z.string().min(1).max(64);
const limit = z.coerce.number().int().min(1).max(100).default(25);
const cursor = z.string().min(1).max(500).optional();

const peopleQuery = z.object({
    q: z.string().max(200).optional(),
    email: z.string().email().max(255).optional(),
    company_id: id.optional(),
    limit,
    cursor,
}).strict();
const companiesQuery = z.object({ q: z.string().max(200).optional(), limit, cursor }).strict();
const dealsQuery = z.object({
    status: z.enum(["open", "won", "lost"]).optional(),
    pipeline_id: id.optional(),
    person_id: id.optional(),
    company_id: id.optional(),
    limit,
    cursor,
}).strict();

const personBody = z.object({
    email: z.string().max(255).optional(),
    linkedin_url: z.string().max(500).optional(),
    full_name: z.string().max(255).optional(),
    first_name: z.string().max(255).optional(),
    last_name: z.string().max(255).optional(),
    headline: z.string().max(500).optional(),
    location: z.string().max(255).optional(),
    company_name: z.string().max(255).optional(),
    company_domain: z.string().max(255).optional(),
}).strict();
const dealBody = z.object({
    title: z.string().min(1).max(255),
    pipeline_id: id.optional(),
    stage_id: id.optional(),
    person_id: id.nullable().optional(),
    company_id: id.nullable().optional(),
    value: z.number().nullable().optional(),
    currency: z.string().length(3).optional(),
    expected_close: z.string().max(10).nullable().optional(),
}).strict();

// ------------------------------------------------------------------------------------------------ shapes (what a caller sees; no internal user ids)

const tagsOf = (tags: any[] | undefined) => (tags ?? []).map((t) => ({ id: t.id, name: t.name }));

export function publicPerson(p: any) {
    return {
        id: p.id, full_name: p.full_name, first_name: p.first_name ?? null, last_name: p.last_name ?? null, headline: p.headline ?? null, location: p.location ?? null,
        profile_url: p.profile_url ?? null, primary_email: p.primary_email ?? null, company: p.company ?? null, company_name: p.company_name ?? null,
        tags: tagsOf(p.tags), properties: p.properties ?? {}, created_at: p.created_at ?? null, last_interaction_at: p.last_interaction_at ?? null,
    };
}
export function publicCompany(c: any) {
    return {
        id: c.id, name: c.name, domain: c.domain ?? null, website: c.website ?? null, industry: c.industry ?? null, size: c.size ?? null,
        linkedin_company_id: c.linkedin_company_id ?? null, tags: tagsOf(c.tags), properties: c.properties ?? {}, created_at: c.created_at ?? null,
        ...(c.people_count !== undefined ? { people_count: c.people_count, open_deals: c.open_deals } : {}),
    };
}
export function publicDeal(d: any) {
    return {
        id: d.id, title: d.title, pipeline_id: d.pipeline_id, stage_id: d.stage_id, status: d.status, value: d.value ?? null, currency: d.currency,
        expected_close: d.expected_close ?? null, person_id: d.person_id ?? null, company_id: d.company_id ?? null, lost_reason: d.lost_reason ?? null,
        closed_at: d.closed_at ?? null, created_at: d.created_at ?? null, updated_at: d.updated_at ?? null, tags: tagsOf(d.tags), properties: d.properties ?? {},
    };
}

export default async function publicApiV1(fastify: any) {
    fastify.addHook("onRequest", async (request: any, reply: any) => {
        // answered before any route logic, and for unknown routes too: nothing of this surface exists until PUBLIC_API_ENABLED=true
        if (!publicApiEnabled()) return publicError(reply, request, 404, "not_enabled", "This endpoint is not available.");
    });
    fastify.setErrorHandler((error: any, request: any, reply: any) => {
        if (error instanceof PublicApiError || error instanceof CrmError) {
            return publicError(reply, request, error.status, error.code, error.message, error.extra ?? {});
        }
        const status = Number(error?.statusCode) || 500;
        if (status === 429) return publicError(reply, request, 429, "rate_limited", "Too many requests. Please slow down.");
        if (status >= 400 && status < 500) return publicError(reply, request, status, status === 413 ? "payload_too_large" : "invalid_request", status === 413 ? "The request body is too large." : "The request could not be read.");
        request.log.error({ err: error, reqId: request.id }, "[PUBLIC_API] unhandled error");
        return publicError(reply, request, 500, "internal_error", "Something went wrong on our side.");
    });
    fastify.setNotFoundHandler((request: any, reply: any) => publicError(reply, request, 404, "not_found", "No such endpoint."));
    fastify.addHook("preHandler", makePublicApiAuth(fastify));

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    const bad = (request: any, reply: any, error: z.ZodError) => reply.code(400).send({ ...violationBody(zodViolations(error)), request_id: request.id });
    const READ = { config: { publicScope: MCP_SCOPE_READ } };
    const WRITE = { config: { publicScope: MCP_SCOPE_WRITE } };
    const list = (items: unknown[], next: string | null) => ({ success: true, data: items, next_cursor: next, has_more: next !== null });

    fastify.get("/workspace", READ, async (request: any) => {
        const ws = (await queryOne(`SELECT id, name FROM workspaces WHERE id = ? LIMIT 1`, [request.workspace.id])) as { id: string; name: string } | null;
        const key = request.publicApiKey;
        return {
            success: true,
            data: {
                workspace: { id: request.workspace.id, name: ws?.name ?? null },
                api_key: { id: key.id, name: key.name, prefix: key.prefix, scopes: scopeNames(key.scopes), expires_at: key.expiresAt },
            },
        };
    });

    fastify.get("/people", READ, async (request: any, reply: any) => {
        const q = peopleQuery.safeParse(request.query ?? {});
        if (!q.success) return bad(request, reply, q.error);
        const ctx = ctxOf(request);
        if (q.data.email) {
            // exact match on any email the person is known by (not only the primary one): look the identifier up, then read that one person
            const personId = await findPersonIdByEmail(ctx.workspaceId, q.data.email);
            if (!personId) return list([], null);
            try {
                return list([publicPerson(await people.getPerson(ctx, personId))], null);
            } catch (err) {
                if (err instanceof CrmError && err.status === 404) return list([], null); // hidden from this key's role
                throw err;
            }
        }
        const res = await people.listPeople(ctx, {
            filters: { q: q.data.q, company_id: q.data.company_id },
            sort: { field: "created", dir: "desc" },
            cursor: q.data.cursor ?? null,
            limit: q.data.limit,
        });
        return list(res.items.map(publicPerson), res.next_cursor);
    });

    fastify.get("/people/:id", READ, async (request: any) => {
        const idParam = id.safeParse(request.params?.id);
        if (!idParam.success) throw new PublicApiError(404, "not_found", "Person not found");
        return { success: true, data: publicPerson(await people.getPerson(ctxOf(request), idParam.data)) };
    });

    fastify.post("/people", WRITE, async (request: any, reply: any) => {
        const body = personBody.safeParse(request.body ?? {});
        if (!body.success) return bad(request, reply, body.error);
        const result = await upsertPublicPerson(ctxOf(request), request.auth.keyId, body.data, request.log);
        const person = await people.getPerson(ctxOf(request), result.personId);
        return reply.code(result.created ? 201 : 200).send({ success: true, created: result.created, data: publicPerson(person) });
    });

    fastify.get("/companies", READ, async (request: any, reply: any) => {
        const q = companiesQuery.safeParse(request.query ?? {});
        if (!q.success) return bad(request, reply, q.error);
        const res = await people.listCompanies(ctxOf(request), { filters: { q: q.data.q }, sort: { field: "created", dir: "desc" }, cursor: q.data.cursor ?? null, limit: q.data.limit });
        return list(res.items.map(publicCompany), res.next_cursor);
    });

    fastify.get("/companies/:id", READ, async (request: any) => {
        const idParam = id.safeParse(request.params?.id);
        if (!idParam.success) throw new PublicApiError(404, "not_found", "Company not found");
        return { success: true, data: publicCompany(await people.getCompany(ctxOf(request), idParam.data)) };
    });

    fastify.get("/deals", READ, async (request: any, reply: any) => {
        const q = dealsQuery.safeParse(request.query ?? {});
        if (!q.success) return bad(request, reply, q.error);
        const { limit: size, cursor: cur, ...filters } = q.data;
        const res = await deals.listDealsPage(ctxOf(request), filters, { limit: size, cursor: cur ?? null });
        return list(res.items.map(publicDeal), res.next_cursor);
    });

    fastify.post("/deals", WRITE, async (request: any, reply: any) => {
        const body = dealBody.safeParse(request.body ?? {});
        if (!body.success) return bad(request, reply, body.error);
        const deal = await deals.createDeal(ctxOf(request), body.data, request.log);
        return reply.code(201).send({ success: true, data: publicDeal(deal) });
    });
}
