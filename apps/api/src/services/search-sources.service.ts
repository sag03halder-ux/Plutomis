/**
 * Live search_index writers for features that own their tables (docs, tasks, CRM people and companies). Each function
 * re-reads the row inside its workspace and writes or removes the index entry, so the callers only pass ids and cannot
 * index something stale or foreign. They never throw: a search index failure must not fail the user's save (the nightly
 * reconcile repairs it). The same rules are applied in SQL by the reconcile job (search-index.service.ts, SOURCES).
 */
import { queryOne } from "@plutomis/db";
import { removeSearchDocument, upsertSearchDocument, MAX_BODY_CHARS } from "./search-index.service.js";
import { indexLeadNow } from "./search-leads.service.js";

/** The LinkedIn slug of a profile address (what follows /in/), as the SQL of the reconcile takes it; null when there is none. */
export function profileSlug(url: string | null | undefined): string | null {
    const u = String(url ?? "");
    if (!u.includes("/in/")) return null;
    return u.split("/in/").pop()!.split("/")[0]!.split("?")[0]!.split("#")[0]! || null;
}

type Log = { warn?: (...a: any[]) => void } | null | undefined;

async function guarded(log: Log, label: string, fn: () => Promise<unknown>): Promise<void> {
    try {
        await fn();
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err) }, `[SEARCH] ${label} not indexed`);
    }
}

export function indexDoc(workspaceId: string, id: string, log?: Log): Promise<void> {
    return guarded(log, "doc", async () => {
        const row = await queryOne<any>("SELECT title, content_md, visibility, created_by, archived_at, deleted_at FROM docs WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
        if (!row || row.deleted_at) return removeSearchDocument({ workspaceId, entityType: "doc", entityId: id });
        const isPrivate = row.visibility === "private";
        return upsertSearchDocument({
            workspaceId,
            entityType: "doc",
            entityId: id,
            title: row.title || "Untitled",
            body: String(row.content_md ?? "").slice(0, MAX_BODY_CHARS),
            tags: row.archived_at ? "archived" : null,
            visibility: isPrivate ? "private" : "workspace",
            ownerUserId: isPrivate ? row.created_by : null,
            hidden: !!row.archived_at,
            href: `/docs/${id}`,
        });
    });
}

export function indexTask(workspaceId: string, id: string, log?: Log): Promise<void> {
    return guarded(log, "task", async () => {
        const row = await queryOne<any>("SELECT title, description_md, status, deleted_at FROM tasks WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
        if (!row || row.deleted_at || !row.title) return removeSearchDocument({ workspaceId, entityType: "task", entityId: id });
        return upsertSearchDocument({ workspaceId, entityType: "task", entityId: id, title: row.title, body: row.description_md || null, tags: row.status, href: `/tasks?task=${id}` });
    });
}

export function indexPerson(workspaceId: string, id: string, log?: Log): Promise<void> {
    return guarded(log, "person", async () => {
        const row = await queryOne<any>("SELECT full_name, headline, company_name, location, primary_email, profile_url, hidden, merged_into FROM people WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
        if (!row || !row.full_name) return removeSearchDocument({ workspaceId, entityType: "person", entityId: id });
        return upsertSearchDocument({
            workspaceId,
            entityType: "person",
            entityId: id,
            title: row.full_name,
            body: [row.headline, row.company_name, row.location, row.primary_email, profileSlug(row.profile_url)].filter(Boolean).join(" | ") || null,
            hidden: Number(row.hidden) === 1 || !!row.merged_into,
            href: `/crm/people/${id}`,
        });
    });
}

export function indexCompany(workspaceId: string, id: string, log?: Log): Promise<void> {
    return guarded(log, "company", async () => {
        const row = await queryOne<any>("SELECT name, domain, website, industry, hidden FROM companies WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
        if (!row || !row.name) return removeSearchDocument({ workspaceId, entityType: "company", entityId: id });
        return upsertSearchDocument({
            workspaceId,
            entityType: "company",
            entityId: id,
            title: row.name,
            body: [row.domain, row.website, row.industry].filter(Boolean).join(" ") || null,
            hidden: Number(row.hidden) === 1,
            href: `/crm/companies/${id}`,
        });
    });
}

/**
 * Index one lead now, or remove it when it is gone. Looked up inside the workspace. Imports do not call this: the
 * incremental indexer (search-leads.service.ts, every 2 minutes) picks those up. It exists for explicit calls.
 */
export function indexLead(workspaceId: string, id: string, log?: Log): Promise<void> {
    return indexLeadNow(workspaceId, id, log);
}
