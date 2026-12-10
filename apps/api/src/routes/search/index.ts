/**
 * GET /api/v1/search?q=&types=lead,campaign,file&mode=auto|name|text&limit=5
 *
 * Unified workspace search over search_index (services/search-index.service.ts). Workspace from the verified request;
 * private documents are returned only to their owner. The result is grouped by type, each group capped at `limit`:
 *
 *   { success, q, mode, groups: [{ type, label, total, results: [{ type, id, title, snippet, tags, href, updated_at, score, meta? }] }] }
 *
 * auto mode (default) merges name prefix / word-start hits with full text hits (headline, company, email, LinkedIn slug,
 * campaign...) and ranks them: exact name, name prefix, word of the name, text. name mode is the title match alone, text
 * mode is full text over title and body. Empty groups are left out. Groups are ordered people first, then leads, then
 * the rest.
 *
 * People and leads: a lead that has a CRM person is not listed (the person is); person results carry
 * meta { campaigns, leads }. A search restricted to types=lead lists every lead. A lead group's `total` is an upper bound
 * when more leads match than were listed (it still counts the leads shown as their person).
 */
import { z } from "zod";
import { isEntityType } from "@plutomis/shared-constants";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { BUILT_IN_SEARCH_TYPES, MAX_QUERY_CHARS, SEARCH_TYPE_LABELS, searchWorkspace, searchWorkspaceGrouped } from "../../services/search-index.service.js";

const searchQuery = z.object({
    q: z.string().trim().min(1).max(MAX_QUERY_CHARS),
    types: z
        .string()
        .max(300)
        .optional()
        .transform((v) => (v ? v.split(",").map((t) => t.trim()).filter(Boolean) : [])),
    mode: z.enum(["auto", "name", "text"]).default("auto"),
    limit: z.coerce.number().int().min(1).max(20).default(5),
});

/** People first (they are what a name query is after), then leads, then the built-in order. */
const GROUP_ORDER = ["person", "lead", ...BUILT_IN_SEARCH_TYPES.filter((t) => t !== "person" && t !== "lead")];
const byGroupOrder = (types: string[]) => [...types].sort((a, b) => (GROUP_ORDER.indexOf(a) + 1 || 99) - (GROUP_ORDER.indexOf(b) + 1 || 99));

const searchRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/search", async (request: any, reply: any) => {
        const q = parseWithViolations(searchQuery, request.query ?? {}, reply);
        if (!q) return;
        const bad = q.types.find((t) => !isEntityType(t));
        if (bad) return reply.code(400).send({ success: false, error: { code: "invalid_request", message: `Unknown type: ${bad}` } });
        const types = byGroupOrder(q.types.length > 0 ? [...new Set(q.types)] : BUILT_IN_SEARCH_TYPES);
        const label = (type: string) => (SEARCH_TYPE_LABELS as Record<string, string>)[type] ?? type;
        let groups: { type: string; label: string; total: number; results: any[] }[];
        if (q.mode === "auto") {
            const found = await searchWorkspaceGrouped({ workspaceId: request.workspace.id, userId: request.auth.userId, q: q.q, types, perTypeLimit: q.limit });
            groups = found.map((g) => ({ type: g.type, label: label(g.type), total: g.total, results: g.hits }));
        } else {
            // name and text modes: one query per type; leads are hidden behind their person only when people are searched too
            const hideLinkedLeads = types.includes("person");
            groups = await Promise.all(
                types.map(async (type) => {
                    const res = await searchWorkspace({ workspaceId: request.workspace.id, userId: request.auth.userId, q: q.q, types: [type], mode: q.mode, limit: q.limit, hideLinkedLeads });
                    return { type, label: label(type), total: res.total, results: res.hits };
                }),
            );
        }
        return reply.send({ success: true, q: q.q, mode: q.mode, groups: groups.filter((g) => g.results.length > 0) });
    });
};

export default searchRoutes;
