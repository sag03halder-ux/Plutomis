/**
 * The approval inbox (migration 69 adds nothing: it reads what exists). One list of everything that waits for a person:
 *   plans                 Pluto plans the person has not approved or finished (their own)
 *   confirmations         confirm cards the agent staged (their own, not expired): changes to the profile, the reply bot, meeting types, deletes ...
 *   memories              memory chips waiting for a yes (their own)  - internal, may be approved in bulk
 *   meeting_actions       next actions proposed from meeting notes, on the notes the person may see - tasks, CRM notes and memories are internal
 *   playbook_actions     next steps playbooks proposed (migration 70), without people hidden from the person; tasks and CRM notes or fields are internal
 *   bot_drafts / handoffs reply bot drafts and open handoffs, without leads of people hidden from the person (admins see all)
 * Role aware: a viewer gets an empty inbox (they cannot approve anything); members see their own cards and the notes and leads they may see; admins and owners
 * see the whole workspace's bot queue. Messages, quotes, bookings, profile and bot changes are never bulk approved: only tasks, CRM notes and memories.
 */
import type { Db } from "../business-profile/profile.service.js";
import { visibleSql } from "../meeting-notes/access.js";
import { isInternalKind } from "../../lib/meeting-note-actions.js";
import { canActAlone } from "../../lib/playbooks.js";
import { visibleActionSql } from "../playbooks/common.js";

export type ApprovalItem = { id: string; title: string; summary: string | null; kind: string; created_at: string | null; href: string; internal: boolean };
export type ApprovalGroup = { key: "plans" | "confirmations" | "memories" | "meeting_actions" | "playbook_actions" | "bot_drafts" | "bot_handoffs"; label: string; count: number; href: string; bulk_count: number; items: ApprovalItem[] };
export type Approvals = { total: number; bulk_approvable: number; read_only: boolean; groups: ApprovalGroup[] };
export type ApprovalCtx = { workspaceId: string; userId: string; role: string };

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const clip = (s: unknown, n: number) => {
    const t = s == null ? "" : String(s);
    return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
};
const parse = (v: unknown, fb: any = null) => {
    if (v == null || v === "") return fb;
    if (typeof v !== "string") return v;
    try {
        return JSON.parse(v);
    } catch {
        return fb;
    }
};
const isAdmin = (c: ApprovalCtx) => c.role === "owner" || c.role === "admin";
const optional = async <T>(fn: () => Promise<T>, fb: T): Promise<T> => {
    try {
        return await fn();
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE" || err?.code === "ER_BAD_FIELD_ERROR") return fb;
        throw err;
    }
};
const LIMIT = 8;

export const MEETING_ACTION_BULK_KINDS = ["task", "crm_update", "memory"] as const;

export async function loadApprovals(db: Db, ctx: ApprovalCtx): Promise<Approvals> {
    if (ctx.role === "viewer") return { total: 0, bulk_approvable: 0, read_only: true, groups: [] };
    const groups: ApprovalGroup[] = [];
    const ws = ctx.workspaceId;

    // ---- the person's own plans, confirm cards and memory chips
    const plans = (await optional(() => db.query(`SELECT id, title, summary, status, created_at FROM copilot_plans WHERE workspace_id = ? AND user_id = ? AND status IN ('draft','approved','failed') ORDER BY created_at DESC LIMIT 50`, [ws, ctx.userId]), [])) as any[];
    if (plans.length) groups.push({ key: "plans", label: "Plans to approve", count: plans.length, bulk_count: 0, href: `/copilot?tab=approvals`, items: plans.slice(0, LIMIT).map((p) => ({ id: p.id, title: clip(p.title, 120), summary: p.status === "failed" ? "A step failed" : clip(p.summary, 160) || null, kind: "plan", created_at: iso(p.created_at), href: `/copilot?plan=${p.id}`, internal: false })) });

    const cards = (await optional(() => db.query(
        `SELECT id, tool, kind, summary, open_url, created_at FROM agent_actions WHERE workspace_id = ? AND user_id = ? AND status = 'pending' AND kind IN ('confirmation','memory_proposal') AND (expires_at IS NULL OR expires_at > NOW(3)) ORDER BY created_at DESC LIMIT 100`,
        [ws, ctx.userId],
    ), [])) as any[];
    const confirmations = cards.filter((c) => c.kind === "confirmation");
    const memories = cards.filter((c) => c.kind === "memory_proposal");
    if (confirmations.length) groups.push({ key: "confirmations", label: "Changes waiting for you", count: confirmations.length, bulk_count: 0, href: `/copilot?tab=approvals`, items: confirmations.slice(0, LIMIT).map((c) => ({ id: c.id, title: clip(c.summary, 140), summary: null, kind: c.tool, created_at: iso(c.created_at), href: c.open_url || `/copilot?action=${c.id}`, internal: false })) });
    if (memories.length) groups.push({ key: "memories", label: "Memories to remember", count: memories.length, bulk_count: memories.length, href: `/memory`, items: memories.slice(0, LIMIT).map((c) => ({ id: c.id, title: clip(c.summary, 140), summary: null, kind: "memory", created_at: iso(c.created_at), href: `/memory`, internal: true })) });

    // ---- meeting note actions, on the notes this person may see
    const vis = visibleSql({ workspaceId: ws, userId: ctx.userId, role: ctx.role }, "r");
    const acts = (await optional(() => db.query(
        `SELECT na.id, na.note_id, na.kind, na.title, na.payload_json, na.flags_json, na.created_at, r.title AS note_title FROM meeting_note_actions na
           JOIN meeting_recordings r ON r.workspace_id = na.workspace_id AND r.id = na.note_id
          WHERE na.workspace_id = ? AND na.status = 'proposed' AND ${vis.sql} ORDER BY na.created_at DESC LIMIT 200`,
        [ws, ...vis.params],
    ), [])) as any[];
    if (acts.length) {
        const bulk = acts.filter((a) => isInternalKind(a.kind, parse(a.payload_json, {})) && !(parse(a.flags_json, []) as any[]).some((f) => f?.severity === "check"));
        groups.push({ key: "meeting_actions", label: "Next actions from meetings", count: acts.length, bulk_count: bulk.length, href: `/meeting-notes`, items: acts.slice(0, LIMIT).map((a) => ({ id: a.id, title: clip(a.title, 140), summary: a.note_title ? `From ${clip(a.note_title, 60)}` : null, kind: a.kind, created_at: iso(a.created_at), href: `/meeting-notes/${a.note_id}`, internal: bulk.includes(a) })) });
    }

    // ---- next steps proposed by playbooks (the same hidden-person rule as everywhere: a member never sees them)
    const pacts = (await optional(() => db.query(
        `SELECT pa.id, pa.kind, pa.title, pa.payload_json, pa.flags_json, pa.created_at, pb.name AS playbook_name FROM playbook_actions pa JOIN playbooks pb ON pb.workspace_id = pa.workspace_id AND pb.id = pa.playbook_id
          WHERE pa.workspace_id = ? AND pa.status = 'proposed' AND (pa.expires_at IS NULL OR pa.expires_at >= NOW(3)) AND ${visibleActionSql({ role: ctx.role }, "pa")} ORDER BY pa.created_at DESC LIMIT 200`,
        [ws],
    ), [])) as any[];
    if (pacts.length) {
        const safe = pacts.filter((a) => canActAlone(a.kind, parse(a.payload_json, {})?.op) && !(parse(a.flags_json, []) as any[]).some((f) => f?.severity === "check"));
        groups.push({ key: "playbook_actions", label: "Next steps from playbooks", count: pacts.length, bulk_count: safe.length, href: "/settings?tab=playbooks&view=inbox", items: pacts.slice(0, LIMIT).map((a) => ({ id: a.id, title: clip(a.title, 140), summary: `From ${clip(a.playbook_name, 60)}`, kind: a.kind, created_at: iso(a.created_at), href: "/settings?tab=playbooks&view=inbox", internal: safe.includes(a) })) });
    }

    // ---- the reply bot queue, without people hidden from this person
    const hide = isAdmin(ctx) ? "" : ` AND NOT EXISTS (SELECT 1 FROM leads hl JOIN people hp ON hp.workspace_id = hl.workspace_id AND hp.id = hl.person_id WHERE hl.workspace_id = d.workspace_id AND hl.id = d.lead_id AND hp.hidden = 1)`;
    const drafts = (await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM bot_drafts d WHERE d.workspace_id = ? AND d.status = 'pending'${hide}`, [ws]), { n: 0 })) as any;
    if (Number(drafts?.n) > 0) groups.push({ key: "bot_drafts", label: "Reply bot drafts to review", count: Number(drafts.n), bulk_count: 0, href: "/bot/review", items: [] });
    const hideH = isAdmin(ctx) ? "" : hide.replace(/d\./g, "h.");
    const handoffs = (await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM bot_handoffs h WHERE h.workspace_id = ? AND h.status = 'open'${hideH}`, [ws]), { n: 0 })) as any;
    if (Number(handoffs?.n) > 0) groups.push({ key: "bot_handoffs", label: "Leads that need a person", count: Number(handoffs.n), bulk_count: 0, href: "/bot/review", items: [] });

    return { total: groups.reduce((s, g) => s + g.count, 0), bulk_approvable: groups.reduce((s, g) => s + g.bulk_count, 0), read_only: false, groups };
}

/** Counts only, for the badge on the header button and the Today list (cheap: one call, no items). */
export async function approvalCounts(db: Db, ctx: ApprovalCtx): Promise<{ total: number; by: Record<string, number> }> {
    const a = await loadApprovals(db, ctx);
    return { total: a.total, by: Object.fromEntries(a.groups.map((g) => [g.key, g.count])) };
}
