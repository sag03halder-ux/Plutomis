/**
 * Linking email threads to leads and people.
 *
 * Automatic linking happens only on a CONFIRMED match: an external participant address equal (after normalising) to an email
 * identifier of a person (person_identifiers, kind email) or to a lead's email. All matches must point to one person or one lead;
 * two different people (or none) mean no link. Names are never compared. A person's explicit "link to person" action always wins
 * and switches automatic linking off for that thread (link_source manual or unlinked).
 */
import { query, queryOne, execute } from "@plutomis/db";
import { currentPersonId } from "../../crm/identity.service.js";

export type LeadMatch = {
    personId: string | null;
    /** the most recently updated lead of the matched person (or the one lead matched by email) */
    leadId: string | null;
    /** every lead of the matched person or with the matched email: what suppression and takeover act on */
    leads: { id: string; profile_id: string | null; person_id: string | null }[];
    conflict: boolean;
};

const EMPTY: LeadMatch = { personId: null, leadId: null, leads: [], conflict: false };
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

export async function matchByEmails(workspaceId: string, emails: string[]): Promise<LeadMatch> {
    const list = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 60);
    if (list.length === 0) return EMPTY;
    const [idents, leadRows] = (await Promise.all([
        query(`SELECT DISTINCT person_id FROM person_identifiers WHERE workspace_id = ? AND kind = 'email' AND value_norm IN (${marks(list.length)})`, [workspaceId, ...list]),
        query(`SELECT id, person_id, profile_id FROM leads WHERE workspace_id = ? AND email IN (${marks(list.length)})`, [workspaceId, ...list]),
    ])) as [{ person_id: string }[], { id: string; person_id: string | null; profile_id: string | null }[]];

    const entities = new Set<string>();
    const personIds = new Set<string>();
    for (const r of idents) {
        const cur = await currentPersonId(workspaceId, r.person_id);
        if (cur) personIds.add(cur);
    }
    for (const l of leadRows) {
        if (l.person_id) {
            const cur = await currentPersonId(workspaceId, l.person_id);
            if (cur) personIds.add(cur);
            else entities.add(`lead:${l.id}`);
        } else entities.add(`lead:${l.id}`);
    }
    for (const p of personIds) entities.add(`person:${p}`);
    if (entities.size === 0) return EMPTY;
    if (entities.size > 1) return { ...EMPTY, conflict: true };

    const personId = personIds.size === 1 ? [...personIds][0]! : null;
    const leads = personId
        ? ((await query(`SELECT id, person_id, profile_id FROM leads WHERE workspace_id = ? AND person_id = ? ORDER BY updated_at DESC, id LIMIT 50`, [workspaceId, personId])) as any[])
        : leadRows;
    const merged = new Map<string, any>();
    for (const l of [...leads, ...leadRows]) merged.set(l.id, l);
    return { personId, leadId: leads[0]?.id ?? leadRows[0]?.id ?? null, leads: [...merged.values()], conflict: false };
}

/** Leads (id and profile id) that have one of these emails or belong to a person that has it: for the send gate. */
export async function leadsForEmails(workspaceId: string, emails: string[]): Promise<{ id: string; profile_id: string | null; person_id: string | null }[]> {
    const list = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 60);
    if (list.length === 0) return [];
    const rows = (await query(
        `SELECT DISTINCT l.id, l.profile_id, l.person_id FROM leads l
          WHERE l.workspace_id = ? AND (l.email IN (${marks(list.length)})
             OR l.person_id IN (SELECT person_id FROM person_identifiers WHERE workspace_id = ? AND kind = 'email' AND value_norm IN (${marks(list.length)})))`,
        [workspaceId, ...list, workspaceId, ...list],
    )) as any[];
    const personIds = [...new Set(rows.map((r) => r.person_id).filter(Boolean))] as string[];
    if (personIds.length === 0) return rows;
    const siblings = (await query(`SELECT id, profile_id, person_id FROM leads WHERE workspace_id = ? AND person_id IN (${marks(personIds.length)})`, [workspaceId, ...personIds])) as any[];
    const out = new Map<string, any>();
    for (const r of [...rows, ...siblings]) out.set(r.id, r);
    return [...out.values()];
}

/** Applies the confirmed match to a thread unless a person already decided. Returns true when the link changed. */
export async function autoLinkThread(workspaceId: string, threadId: string): Promise<boolean> {
    const thread = (await queryOne(`SELECT id, link_source, person_id, lead_id FROM email_threads WHERE id = ? AND workspace_id = ?`, [threadId, workspaceId])) as any;
    if (!thread || thread.link_source === "manual" || thread.link_source === "unlinked") return false;
    const external = (await query(`SELECT address FROM email_participants WHERE thread_id = ? AND workspace_id = ? AND is_self = 0`, [threadId, workspaceId])) as { address: string }[];
    const m = await matchByEmails(workspaceId, external.map((e) => e.address));
    if (m.conflict || (!m.personId && !m.leadId)) {
        if (thread.link_source === "email_match") {
            // the evidence is gone or became ambiguous: drop the automatic link rather than keep a guess
            await execute(`UPDATE email_threads SET person_id = NULL, lead_id = NULL, link_source = NULL WHERE id = ? AND workspace_id = ?`, [threadId, workspaceId]);
            return true;
        }
        return false;
    }
    if (thread.person_id === m.personId && thread.lead_id === m.leadId) return false;
    await execute(`UPDATE email_threads SET person_id = ?, lead_id = ?, link_source = 'email_match' WHERE id = ? AND workspace_id = ?`, [m.personId, m.leadId, threadId, workspaceId]);
    return true;
}
