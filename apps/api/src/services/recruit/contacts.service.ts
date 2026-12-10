/**
 * Agency mode: a candidate's email addresses and phone numbers (migration 122). One set per person per workspace (keyed by the LinkedIn identity, the
 * same key as recruit_candidates.profile_key), shared by every job they are in and by their talent pool entry.
 *
 * One source of truth for the email campaigns send to: leads.email. Campaign email steps (cron-handle-email-leads) read the lead's email and nothing
 * else, so setting a candidate's email copies the primary address to the lead of EVERY job the person is in (leads.email, email_source,
 * contact_emails, the migration 29 fields). No column is added to `leads` and the send engine is not changed. Phone numbers are kept here only.
 *
 * Sources: manual (typed by a recruiter), linkedin (the profile's contact info, on "Refresh profile"), csv (an email that came with an import),
 * reply (an address the candidate confirmed in a reply, the booking bot's chat_confirmed). Rules:
 *   - a typed value always wins: LinkedIn only fills an EMPTY list, and never after "Remove contact details";
 *   - removing clears the person's emails and phones here and on every lead of theirs in the workspace, and logs who and when (not the values);
 *   - viewers read; members and up edit; removing is for a workspace owner/admin or the person's owner in the talent pool.
 * None of this is ever part of the client's shortlist page (shortlists.service builds that page without reading this table).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { CrmError, badRequest, isAdmin, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { extractProfileEmails, normalizeEmail } from "../../lib/profile-contact.js";
import { requireAgency } from "./clients.service.js";
import { touchPeople } from "./pool-core.js";

export const CONTACT_SOURCES = ["manual", "linkedin", "csv", "reply"] as const;
export type ContactSource = (typeof CONTACT_SOURCES)[number];
export const MAX_EMAILS = 5;
export const MAX_PHONES = 3;

export interface ContactEntry { value: string; source: ContactSource; primary: boolean; at: string | null; by: string | null }
export interface ContactsView {
    emails: ContactEntry[];
    phones: ContactEntry[];
    removed: { at: string; by: string | null } | null;
    can_edit: boolean;
    can_remove: boolean;
    leads: number;
}

const marks = (xs: unknown[]) => xs.map(() => "?").join(",");
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const parse = <T>(raw: unknown, fallback: T): T => {
    if (!raw) return fallback;
    try {
        return (typeof raw === "string" ? JSON.parse(raw) : raw) ?? fallback;
    } catch {
        return fallback;
    }
};

// ---- pure ----------------------------------------------------------------------------------------------------------------------------------------

/** A phone number as typed, tidied: spaces collapsed, only digits and + ( ) - . / and spaces, 6 to 20 digits. Null when it is not a phone number. */
export function normalizePhone(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const v = raw.replace(/\s+/g, " ").trim();
    if (!v || v.length > 40 || !/^\+?[0-9 ()./-]+$/.test(v)) return null;
    const digits = v.replace(/\D/g, "").length;
    return digits >= 6 && digits <= 20 ? v : null;
}

/** Where a lead's email came from, in this feature's words (leads.email_source). An email with no source came with an import. */
export function sourceOfLead(emailSource: unknown): ContactSource {
    const s = String(emailSource ?? "").toLowerCase();
    if (s === "linkedin") return "linkedin";
    if (s === "chat_confirmed" || s === "reply") return "reply";
    if (s === "manual" || s === "recruit") return "manual";
    return "csv";
}
const leadSource = (s: ContactSource) => (s === "reply" ? "chat_confirmed" : s);

/** Exactly one primary when there is anything; the first one when none is marked. */
export function withOnePrimary(list: ContactEntry[]): ContactEntry[] {
    const i = Math.max(0, list.findIndex((e) => e.primary));
    return list.map((e, k) => ({ ...e, primary: k === i }));
}

/**
 * The new list from what the recruiter sent. Values already known keep their source and date (a LinkedIn address edited by nobody stays "from
 * LinkedIn"); new values are "manual", by the actor, now. Throws on a bad value.
 */
export function planList(kind: "email" | "phone", known: ContactEntry[], input: Array<{ value: string; primary?: boolean }>, actor: string, now: string): ContactEntry[] {
    const norm = kind === "email" ? normalizeEmail : normalizePhone;
    const max = kind === "email" ? MAX_EMAILS : MAX_PHONES;
    const out: ContactEntry[] = [];
    for (const it of input) {
        const value = norm(it?.value);
        if (!value) throw badRequest(kind === "email" ? `"${String(it?.value ?? "").slice(0, 60)}" is not an email address` : `"${String(it?.value ?? "").slice(0, 40)}" is not a phone number`);
        if (out.some((e) => e.value === value)) continue;
        const old = known.find((e) => e.value === value);
        out.push(old ? { ...old, primary: !!it.primary } : { value, source: "manual", primary: !!it.primary, at: now, by: actor });
    }
    if (out.length > max) throw badRequest(`Up to ${max} ${kind === "email" ? "email addresses" : "phone numbers"}`);
    return withOnePrimary(out);
}

/** The lead's emails as entries (lead.email first, then contact_emails), for people whose details were never edited here. */
export function entriesFromLeads(leads: Array<{ email: string | null; email_source: string | null; contact_emails: unknown; updated_at: unknown }>): ContactEntry[] {
    const out: ContactEntry[] = [];
    for (const l of leads) {
        const primary = normalizeEmail(l.email);
        const src = sourceOfLead(l.email_source);
        if (primary && !out.some((e) => e.value === primary)) out.push({ value: primary, source: src, primary: false, at: iso(l.updated_at), by: null });
        for (const raw of parse<unknown[]>(l.contact_emails, [])) {
            const e = normalizeEmail(raw);
            // contact_emails are what LinkedIn listed (migration 29), unless the address is the lead's own email
            if (e && !out.some((x) => x.value === e)) out.push({ value: e, source: e === primary ? src : "linkedin", primary: false, at: iso(l.updated_at), by: null });
        }
    }
    return out;
}

// ---- lookups -------------------------------------------------------------------------------------------------------------------------------------

interface Person { profile_key: string; profile_ids: string[]; lead_ids: string[]; owner_id: string | null }

async function person(ctx: CrmContext, profileKey: string, fallbackOwner: string | null = null): Promise<Person> {
    const cands = await query<any>("SELECT profile_id, lead_id FROM recruit_candidates WHERE workspace_id = ? AND profile_key = ? LIMIT 200", [ctx.workspaceId, profileKey]);
    const pool = await queryOne<any>("SELECT owner_id, profile_id FROM recruit_people WHERE workspace_id = ? AND profile_key = ? LIMIT 1", [ctx.workspaceId, profileKey]);
    const ids = new Set<string>();
    for (const c of cands) if (c.profile_id) ids.add(String(c.profile_id));
    if (pool?.profile_id) ids.add(String(pool.profile_id));
    return {
        profile_key: profileKey,
        profile_ids: [...ids],
        lead_ids: [...new Set(cands.map((c: any) => c.lead_id).filter(Boolean).map(String))],
        owner_id: pool?.owner_id ?? fallbackOwner,
    };
}

/** The person behind a candidate (the same 404 for a candidate of another workspace). */
export async function personOfCandidate(ctx: CrmContext, candidateId: string): Promise<Person> {
    const c = await queryOne<any>("SELECT profile_key, created_by FROM recruit_candidates WHERE id = ? AND workspace_id = ? LIMIT 1", [candidateId, ctx.workspaceId]);
    if (!c) throw notFound("Candidate");
    return person(ctx, String(c.profile_key), c.created_by ?? null);
}

/** The person behind a talent pool entry. */
export async function personOfPoolEntry(ctx: CrmContext, poolId: string): Promise<Person> {
    const p = await queryOne<any>("SELECT profile_key FROM recruit_people WHERE id = ? AND workspace_id = ? LIMIT 1", [poolId, ctx.workspaceId]);
    if (!p) throw notFound("Person");
    return person(ctx, String(p.profile_key));
}

async function leadsOf(ctx: CrmContext, ids: string[]) {
    if (!ids.length) return [];
    // two plain lookups (recruit tables, then leads): the collations may differ, so never a JOIN
    return query<any>(`SELECT id, email, email_source, contact_emails, updated_at FROM leads WHERE workspace_id = ? AND id IN (${marks(ids)})`, [ctx.workspaceId, ...ids]);
}

const canRemove = (ctx: CrmContext, p: Person) => ctx.role !== "viewer" && (isAdmin(ctx) || (!!p.owner_id && p.owner_id === ctx.userId));

async function log(ctx: CrmContext, profileKey: string, action: "set" | "linkedin" | "removed", emails: number, phones: number, leads: number) {
    await execute("INSERT INTO recruit_contact_log (id, workspace_id, profile_key, action, actor_id, emails, phones, leads_changed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [randomUUID(), ctx.workspaceId, profileKey, action, ctx.userId, emails, phones, leads]);
}

// ---- read ----------------------------------------------------------------------------------------------------------------------------------------

export async function getContacts(ctx: CrmContext, p: Person): Promise<ContactsView> {
    await requireAgency(ctx);
    const row = await queryOne<any>("SELECT * FROM recruit_contacts WHERE workspace_id = ? AND profile_key = ? LIMIT 1", [ctx.workspaceId, p.profile_key]);
    const leads = await leadsOf(ctx, p.lead_ids);
    const stored = parse<ContactEntry[]>(row?.emails_json, []);
    // emails that reached a lead since (a CSV import, a reply the bot confirmed) are shown too, with their own source
    const extra = entriesFromLeads(leads).filter((e) => !stored.some((s) => s.value === e.value));
    return {
        emails: withOnePrimary([...stored, ...extra]),
        phones: withOnePrimary(parse<ContactEntry[]>(row?.phones_json, [])),
        removed: row?.removed_at ? { at: iso(row.removed_at)!, by: row.removed_by ?? null } : null,
        can_edit: ctx.role !== "viewer",
        can_remove: canRemove(ctx, p),
        leads: leads.length,
    };
}

// ---- write ---------------------------------------------------------------------------------------------------------------------------------------

/** Copies the person's emails to every lead of their jobs: the primary becomes leads.email (what email steps send to). Returns how many changed. */
async function syncLeads(ctx: CrmContext, p: Person, emails: ContactEntry[], onlyEmpty = false): Promise<number> {
    if (!p.lead_ids.length) return 0;
    const primary = emails.find((e) => e.primary) ?? null;
    const all = emails.length ? JSON.stringify(emails.map((e) => e.value)) : null;
    const res: any = await execute(
        `UPDATE leads SET email = ?, email_source = ?, contact_emails = ? WHERE workspace_id = ? AND id IN (${marks(p.lead_ids)})${onlyEmpty ? " AND (email IS NULL OR email = '')" : ""}`,
        [primary?.value ?? null, primary ? leadSource(primary.source) : null, all, ctx.workspaceId, ...p.lead_ids],
    );
    return Number(res?.affectedRows ?? 0);
}

export interface ContactsInput { emails?: Array<{ value: string; primary?: boolean }>; phones?: Array<{ value: string; primary?: boolean }> }

/** Replaces the person's emails and/or phones with what the recruiter sent (members and up), and copies the emails to their leads. */
export async function setContacts(ctx: CrmContext, p: Person, input: ContactsInput): Promise<ContactsView> {
    requireWrite(ctx);
    await requireAgency(ctx);
    const now = new Date().toISOString();
    const current = await getContacts(ctx, p);
    const emails = input.emails !== undefined ? planList("email", current.emails, input.emails, ctx.userId, now) : current.emails;
    const phones = input.phones !== undefined ? planList("phone", current.phones, input.phones, ctx.userId, now) : current.phones;
    await execute(
        `INSERT INTO recruit_contacts (workspace_id, profile_key, emails_json, phones_json, updated_by) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE emails_json = VALUES(emails_json), phones_json = VALUES(phones_json), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, p.profile_key, JSON.stringify(emails), JSON.stringify(phones), ctx.userId],
    );
    const changed = input.emails !== undefined ? await syncLeads(ctx, p, emails) : 0;
    await log(ctx, p.profile_key, "set", emails.length, phones.length, changed);
    await touchPeople(ctx, [p.profile_key]);
    return getContacts(ctx, p);
}

/**
 * "Refresh profile" found contact info on the LinkedIn profile (Unipile contact_info.emails / phone_numbers): fills only what is EMPTY, with source
 * linkedin, and never after the details were removed. No LinkedIn call here (the caller already made the one call). Returns what was filled.
 */
export async function fillFromLinkedIn(ctx: CrmContext, p: Person, profile: Record<string, any> | null | undefined): Promise<{ emails: number; phones: number }> {
    const found = extractProfileEmails(profile);
    const rawPhones = profile?.contact_info?.phone_numbers ?? profile?.contact_info?.phones ?? profile?.phone_numbers ?? [];
    const phonesFound = [...new Set((Array.isArray(rawPhones) ? rawPhones : [rawPhones]).map((x: any) => normalizePhone(typeof x === "string" ? x : x?.number ?? x?.value)).filter((x): x is string => !!x))].slice(0, MAX_PHONES);
    if (!found.length && !phonesFound.length) return { emails: 0, phones: 0 };
    const current = await getContacts(ctx, p);
    if (current.removed) return { emails: 0, phones: 0 };
    const now = new Date().toISOString();
    const add = (vals: string[]): ContactEntry[] => withOnePrimary(vals.map((value) => ({ value, source: "linkedin" as const, primary: false, at: now, by: null })));
    const emails = current.emails.length ? current.emails : add(found.slice(0, MAX_EMAILS));
    const phones = current.phones.length ? current.phones : add(phonesFound);
    const filled = { emails: current.emails.length ? 0 : emails.length, phones: current.phones.length ? 0 : phones.length };
    if (!filled.emails && !filled.phones) return filled;
    await execute(
        `INSERT INTO recruit_contacts (workspace_id, profile_key, emails_json, phones_json, updated_by) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE emails_json = VALUES(emails_json), phones_json = VALUES(phones_json), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, p.profile_key, JSON.stringify(emails), JSON.stringify(phones), ctx.userId],
    );
    // a lead that already has an email keeps it (whatever its source); only empty leads get the LinkedIn address
    const changed = filled.emails ? await syncLeads(ctx, p, emails, true) : 0;
    await log(ctx, p.profile_key, "linkedin", emails.length, phones.length, changed);
    return filled;
}

/**
 * "Remove contact details": clears the person's emails and phones here and on every lead of theirs in the workspace (their jobs' leads and any other
 * lead with the same LinkedIn id), and logs who and when. A workspace owner/admin or the person's owner. Nothing else about the person changes.
 */
export async function removeContacts(ctx: CrmContext, p: Person): Promise<ContactsView> {
    requireWrite(ctx);
    await requireAgency(ctx);
    if (!canRemove(ctx, p)) throw new CrmError(403, "forbidden", "Only this person's owner or a workspace admin can remove their contact details");
    await execute(
        `INSERT INTO recruit_contacts (workspace_id, profile_key, emails_json, phones_json, removed_at, removed_by, updated_by) VALUES (?, ?, '[]', '[]', NOW(3), ?, ?)
         ON DUPLICATE KEY UPDATE emails_json = '[]', phones_json = '[]', removed_at = NOW(3), removed_by = VALUES(removed_by), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, p.profile_key, ctx.userId, ctx.userId],
    );
    const where: string[] = [];
    const vals: any[] = [];
    if (p.lead_ids.length) { where.push(`id IN (${marks(p.lead_ids)})`); vals.push(...p.lead_ids); }
    if (p.profile_ids.length) { where.push(`profile_id IN (${marks(p.profile_ids)})`); vals.push(...p.profile_ids); }
    let changed = 0;
    if (where.length) {
        const res: any = await execute(`UPDATE leads SET email = NULL, email_source = NULL, contact_emails = NULL WHERE workspace_id = ? AND (${where.join(" OR ")})`, [ctx.workspaceId, ...vals]);
        changed = Number(res?.affectedRows ?? 0);
    }
    await log(ctx, p.profile_key, "removed", 0, 0, changed);
    return getContacts(ctx, p);
}
