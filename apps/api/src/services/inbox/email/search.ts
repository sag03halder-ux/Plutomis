/**
 * Unified search entries for email threads: title = subject, body = who + snippet (never the message body). A thread of a shared
 * account is visible to the workspace; any other is private to the account owner (the search index has no role rule, so
 * owners and admins find other people's private threads in the inbox itself, not in the global search).
 */
import { query, queryOne } from "@plutomis/db";
import { removeSearchDocument, upsertSearchDocument } from "../../search-index.service.js";
import { snippetOf } from "../../../lib/email-inbox.js";

export async function indexEmailThread(workspaceId: string, threadId: string): Promise<void> {
    const t = (await queryOne(
        `SELECT t.id, t.subject, t.snippet, t.participants_json, ea.user_id AS owner_id, COALESCE(eia.shared, 0) AS shared
           FROM email_threads t JOIN email_accounts ea ON ea.id = t.email_account_id AND ea.workspace_id = t.workspace_id
           LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = t.workspace_id AND eia.email_account_id = t.email_account_id
          WHERE t.id = ? AND t.workspace_id = ?`,
        [threadId, workspaceId],
    )) as any;
    if (!t) return;
    let who = "";
    try {
        who = (JSON.parse(t.participants_json ?? "[]") as { address: string; name?: string | null }[]).map((p) => p.name || p.address).join(", ");
    } catch {
        who = "";
    }
    const shared = Number(t.shared) === 1;
    await upsertSearchDocument({
        workspaceId,
        entityType: "email_thread",
        entityId: threadId,
        title: t.subject || "(no subject)",
        body: [who, snippetOf(t.snippet, 200)].filter(Boolean).join(" | "),
        visibility: shared ? "workspace" : "private",
        ownerUserId: shared ? null : t.owner_id,
        href: `/inbox?channel=email&thread=${threadId}`,
    });
}

export async function removeEmailThreadIndex(workspaceId: string, threadId: string): Promise<void> {
    await removeSearchDocument({ workspaceId, entityType: "email_thread", entityId: threadId });
}

/** After the shared switch changes: every thread of the account gets its new visibility. */
export async function reindexAccountThreads(workspaceId: string, accountId: string): Promise<number> {
    const rows = (await query(`SELECT id FROM email_threads WHERE workspace_id = ? AND email_account_id = ?`, [workspaceId, accountId])) as { id: string }[];
    for (const r of rows) await indexEmailThread(workspaceId, r.id).catch(() => undefined);
    return rows.length;
}
