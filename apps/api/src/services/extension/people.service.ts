/**
 * The extension's side panel on a LinkedIn profile: is this person already a lead of the workspace, and the few actions on them.
 *
 * Reads only what the app already shows a member about a lead (lists, campaigns, status, score, notes, owner, the stored preview of the
 * last LinkedIn message: inbox_conversation_preview, the same line the inbox shows). No Unipile or LinkedIn call is made here: the
 * person is matched by the identifiers in the page ADDRESS (public identifier, Sales Navigator member id) against the CRM identifiers and
 * the leads' stored profile ids.
 *
 * Writes go through the app's own code paths and rules:
 *  - add to list: importCsvLeads (the CSV path: no Unipile call, per-list de-duplication, process step "profile_view"), and an import_runs line;
 *  - add to campaign: the person goes into the campaign's list, ONLY when no ACTIVE campaign uses that list, so nothing is sent or started
 *    (a draft or paused campaign sends nothing until a person presses Start or Resume in the app);
 *  - note: appended to the lead's notes (the field the lead drawer shows), never overwriting;
 *  - task: createTask of the Tasks feature (its viewer, link and assignee checks).
 * Every id is checked against the device's workspace; a foreign id is the same 404 as a missing one. Queries never JOIN across tables
 * (collations differ): plain lookups by id lists.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { parseProfileUrl } from "../../lib/crm-identifiers.js";
import { classifyLinkedInUrl, nameFromPublicId, type LinkedInPage } from "../../lib/linkedin-page.js";
import { findPersonIdentifiers, currentPersonId } from "../crm/identity.service.js";
import { importCsvLeads } from "../import-csv-leads.service.js";
import { campaignsFeedingList, recordImportRun } from "../import-runs.service.js";
import { insertLeadSheet } from "../lead-sheets.service.js";
import { createTask as createAppTask, memberRefs, TaskError } from "../tasks.service.js";
import { createTaskBody } from "../../lib/tasks-schemas.js";
import type { DeviceAuth } from "../meeting-notes/devices.service.js";
import { ExtensionError } from "./errors.js";

const isAdmin = (role: string) => role === "owner" || role === "admin";
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
const notFound = (what = "That person") => new ExtensionError(404, "not_found", `${what} was not found in this workspace`);
const quietLog = { info() {}, warn() {}, error() {} };

export type LeadView = {
    id: string;
    name: string;
    headline: string | null;
    company: string | null;
    status: string | null;
    connection_status: string | null;
    list: { id: string; name: string; path: string } | null;
    campaigns: { id: string; name: string; status: string; path: string }[];
    score: { total: number; grade: string | null } | null;
    notes: string | null;
    last_message: { text: string; at: string; from: string } | null;
};

export type PersonView = {
    found: boolean;
    page: { kind: string; public_id?: string; member_id?: string };
    person: { id: string; name: string; owner: string | null; path: string } | null;
    leads: LeadView[];
};

function personPage(url: unknown): LinkedInPage {
    const page = classifyLinkedInUrl(url);
    if (!page || (page.kind !== "profile" && page.kind !== "sales_profile")) throw new ExtensionError(400, "not_a_profile", "Open a LinkedIn profile to see this person.");
    return page;
}

/** The profile ids leads may carry for this page: the public identifier (any case), the provider or Sales Navigator id. */
function candidateProfileIds(page: LinkedInPage): string[] {
    const out = new Set<string>();
    if (page.publicId) out.add(page.publicId);
    if (page.memberId) out.add(page.memberId);
    return [...out];
}

async function findPersonId(auth: DeviceAuth, page: LinkedInPage): Promise<string | null> {
    const ref = parseProfileUrl(page.url);
    if (!ref) return null;
    const rows = await findPersonIdentifiers(auth.workspaceId, [{ kind: ref.kind, value_norm: ref.value } as any]);
    if (!rows.length) return null;
    return currentPersonId(auth.workspaceId, rows[0]!.person_id);
}

async function leadsOf(auth: DeviceAuth, page: LinkedInPage, personId: string | null): Promise<any[]> {
    const cols = `id, name, headline, current_company, status, connection_status, lead_sheet_id, campaign_id, assigned_account_id, notes, person_id, profile_id`;
    const byId = new Map<string, any>();
    if (personId) for (const r of await query<any>(`SELECT ${cols} FROM leads WHERE workspace_id = ? AND person_id = ? ORDER BY created_at DESC LIMIT 25`, [auth.workspaceId, personId])) byId.set(r.id, r);
    const ids = candidateProfileIds(page);
    if (ids.length) for (const r of await query<any>(`SELECT ${cols} FROM leads WHERE workspace_id = ? AND profile_id IN (${marks(ids.length)}) ORDER BY created_at DESC LIMIT 25`, [auth.workspaceId, ...ids])) byId.set(r.id, r);
    return [...byId.values()];
}

async function shapeLeads(auth: DeviceAuth, rows: any[]): Promise<LeadView[]> {
    if (!rows.length) return [];
    const leadIds = rows.map((r) => r.id);
    const sheetIds = [...new Set(rows.map((r) => r.lead_sheet_id).filter(Boolean))];
    const sheets = sheetIds.length ? await query<any>(`SELECT id, name, campaign_id FROM lead_sheets WHERE workspace_id = ? AND id IN (${marks(sheetIds.length)})`, [auth.workspaceId, ...sheetIds]) : [];
    const sheetById = new Map(sheets.map((s: any) => [s.id, s]));
    const directCampaigns = [...new Set([...rows.map((r) => r.campaign_id), ...sheets.map((s: any) => s.campaign_id)].filter(Boolean))];
    const campaigns = sheetIds.length || directCampaigns.length
        ? await query<any>(
            `SELECT id, name, status, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND (${[sheetIds.length ? `lead_sheet_id IN (${marks(sheetIds.length)})` : null, directCampaigns.length ? `id IN (${marks(directCampaigns.length)})` : null].filter(Boolean).join(" OR ")}) LIMIT 50`,
            [auth.workspaceId, ...sheetIds, ...directCampaigns],
        )
        : [];
    const scores = await query<any>(`SELECT lead_id, total_score, score_grade FROM lead_scores WHERE workspace_id = ? AND lead_id IN (${marks(leadIds.length)})`, [auth.workspaceId, ...leadIds]).catch(() => []);
    const scoreBy = new Map(scores.map((s: any) => [s.lead_id, s]));
    const previews = await query<any>(`SELECT lead_id, last_text, last_at, last_from FROM inbox_conversation_preview WHERE workspace_id = ? AND lead_id IN (${marks(leadIds.length)}) ORDER BY last_at DESC`, [auth.workspaceId, ...leadIds]).catch(() => []);
    const previewBy = new Map<string, any>();
    for (const p of previews) if (!previewBy.has(p.lead_id)) previewBy.set(p.lead_id, p);
    return rows.map((r) => {
        const sheet = sheetById.get(r.lead_sheet_id);
        const inCampaigns = campaigns.filter((c: any) => (r.lead_sheet_id && c.lead_sheet_id === r.lead_sheet_id) || c.id === r.campaign_id || (sheet?.campaign_id && c.id === sheet.campaign_id));
        const sc = scoreBy.get(r.id);
        const pv = previewBy.get(r.id);
        return {
            id: r.id,
            name: r.name ?? "",
            headline: r.headline ?? null,
            company: r.current_company ?? null,
            status: r.status ?? null,
            connection_status: r.connection_status ?? null,
            list: sheet ? { id: sheet.id, name: sheet.name ?? "Untitled list", path: `/lists/${sheet.id}` } : null,
            campaigns: [...new Map(inCampaigns.map((c: any) => [c.id, { id: c.id, name: c.name ?? "Untitled campaign", status: c.status ?? "draft", path: `/campaigndetails?id=${c.id}` }])).values()],
            score: sc ? { total: Number(sc.total_score ?? 0), grade: sc.score_grade ?? null } : null,
            notes: r.notes ? String(r.notes).slice(-2000) : null,
            last_message: pv && pv.last_text ? { text: String(pv.last_text).slice(0, 300), at: new Date(pv.last_at).toISOString(), from: pv.last_from } : null,
        };
    });
}

export async function lookupPerson(auth: DeviceAuth, url: unknown): Promise<PersonView> {
    const page = personPage(url);
    const personId = await findPersonId(auth, page);
    let person: PersonView["person"] = null;
    if (personId) {
        const p = await queryOne<any>(`SELECT id, full_name, owner_user_id, hidden FROM people WHERE id = ? AND workspace_id = ?`, [personId, auth.workspaceId]);
        // a hidden person is not shown to members, the same as in the CRM
        if (p && p.hidden && !isAdmin(auth.role)) return { found: false, page: { kind: page.kind, public_id: page.publicId, member_id: page.memberId }, person: null, leads: [] };
        if (p) {
            const owner = p.owner_user_id ? (await memberRefs([p.owner_user_id])).get(p.owner_user_id)?.name ?? null : null;
            person = { id: p.id, name: p.full_name || "", owner, path: `/crm/people/${p.id}` };
        }
    }
    const rows = await leadsOf(auth, page, personId);
    const leads = await shapeLeads(auth, rows);
    return { found: !!person || leads.length > 0, page: { kind: page.kind, public_id: page.publicId, member_id: page.memberId }, person, leads };
}

// ---- lists and campaigns for the pickers ----------------------------------------------------------------------------------

export async function listLists(auth: DeviceAuth) {
    const sheets = await query<any>(`SELECT id, name, lead_count, type, campaign_id FROM lead_sheets WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 200`, [auth.workspaceId]);
    const active = await query<any>(`SELECT id, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND status = 'active'`, [auth.workspaceId]);
    const activeSheets = new Set(active.map((c: any) => c.lead_sheet_id).filter(Boolean));
    const activeIds = new Set(active.map((c: any) => c.id));
    return sheets
        .filter((s: any) => s.type !== "icp_daily")
        .map((s: any) => ({ id: s.id, name: s.name ?? "Untitled list", lead_count: Number(s.lead_count ?? 0), feeds_active_campaign: activeSheets.has(s.id) || (!!s.campaign_id && activeIds.has(s.campaign_id)) }));
}

export async function listCampaigns(auth: DeviceAuth) {
    const rows = await query<any>(`SELECT id, name, status, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND status IN ('draft', 'paused', 'active') ORDER BY updated_at DESC LIMIT 200`, [auth.workspaceId]);
    return rows.map((c: any) => ({ id: c.id, name: c.name ?? "Untitled campaign", status: c.status, has_list: !!c.lead_sheet_id, can_add: (c.status === "draft" || c.status === "paused") && !!c.lead_sheet_id }));
}

// ---- writes -----------------------------------------------------------------------------------------------------------------

function requireWrite(auth: DeviceAuth) {
    if (auth.role === "viewer") throw new ExtensionError(403, "forbidden", "Viewers cannot change anything in this workspace");
}

async function ownedSheet(auth: DeviceAuth, id: unknown) {
    if (typeof id !== "string" || !id) throw notFound("That list");
    const s = await queryOne<any>(`SELECT id, name, workspace_id, type FROM lead_sheets WHERE id = ? AND workspace_id = ?`, [id, auth.workspaceId]);
    if (!s) throw notFound("That list");
    return s;
}

/** A list that an ACTIVE campaign reads would contact a new person on the next run: never add to it from the extension. */
export async function assertNotFeedingActive(auth: DeviceAuth, sheetId: string) {
    const feeding = await campaignsFeedingList(auth.workspaceId, sheetId);
    const running = feeding.filter((c) => c.status === "active");
    if (running.length) {
        throw new ExtensionError(409, "list_feeds_active_campaign", `The campaign "${running[0]!.name}" is running on this list, so anyone added would be contacted right away. Pause it in Plutomis first, or choose another list.`);
    }
}

export function validListName(raw: unknown): string {
    const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
    if (!name || name.length > 120) throw new ExtensionError(400, "invalid_name", "Give the new list a name (up to 120 characters).");
    return name;
}

export async function resolveTargetList(auth: DeviceAuth, body: any, newType: string, extra: Record<string, unknown> = {}): Promise<{ id: string; name: string; created: boolean }> {
    if (body?.lead_sheet_id) {
        const s = await ownedSheet(auth, body.lead_sheet_id);
        if (s.type === "icp_daily") throw new ExtensionError(409, "list_not_allowed", "Daily ICP lists fill themselves. Choose another list.");
        await assertNotFeedingActive(auth, s.id);
        return { id: s.id, name: s.name ?? "Untitled list", created: false };
    }
    const name = validListName(body?.new_list_name);
    const created = await insertLeadSheet(auth.workspaceId, { name, type: newType, import_status: "idle", ...extra });
    return { id: (created as any)?.id ?? (created as any), name, created: true };
}

export async function addPersonToList(auth: DeviceAuth, body: any) {
    requireWrite(auth);
    const page = personPage(body?.url);
    const list = await resolveTargetList(auth, body, "manual");
    const name = page.publicId ? nameFromPublicId(page.publicId) : "Sales Navigator lead";
    const result: any = await importCsvLeads(null, { lead_sheet_id: list.id, rows: [{ profile_url: page.url, name }] }, quietLog);
    if (!result?.success && !(Number(result?.duplicate_count ?? 0) > 0)) throw new ExtensionError(422, "import_failed", "This person could not be added to the list.");
    await recordImportRun({ workspaceId: auth.workspaceId, userId: auth.userId, leadSheetId: list.id, source: "extension", status: "completed", counts: { rows_total: 1, created_count: result.created_count ?? 0, skipped_count: result.skipped_count ?? 0, duplicate_count: result.duplicate_count ?? 0 }, feedsRunningCampaign: false });
    return { added: Number(result.created_count ?? 0) > 0, already_in_list: Number(result.created_count ?? 0) === 0, list: { id: list.id, name: list.name, path: `/lists/${list.id}`, created: list.created }, person: await lookupPerson(auth, page.url) };
}

async function ownedLead(auth: DeviceAuth, leadId: unknown) {
    if (typeof leadId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(leadId)) throw notFound("That lead");
    const lead = await queryOne<any>(`SELECT id, name, profile_url, profile_id, lead_sheet_id, notes, person_id FROM leads WHERE id = ? AND workspace_id = ?`, [leadId, auth.workspaceId]);
    if (!lead) throw notFound("That lead");
    if (lead.person_id && !isAdmin(auth.role)) {
        const p = await queryOne<any>(`SELECT hidden FROM people WHERE id = ? AND workspace_id = ?`, [lead.person_id, auth.workspaceId]);
        if (p?.hidden) throw notFound("That lead");
    }
    return lead;
}

/** Puts the lead's person into a DRAFT or PAUSED campaign's list. Nothing is sent: those campaigns run only after a person starts them. */
export async function addLeadToCampaign(auth: DeviceAuth, leadId: unknown, campaignId: unknown) {
    requireWrite(auth);
    const lead = await ownedLead(auth, leadId);
    if (typeof campaignId !== "string" || !campaignId) throw notFound("That campaign");
    const c = await queryOne<any>(`SELECT id, name, status, lead_sheet_id FROM campaigns WHERE id = ? AND workspace_id = ?`, [campaignId, auth.workspaceId]);
    if (!c) throw notFound("That campaign");
    if (c.status !== "draft" && c.status !== "paused") throw new ExtensionError(409, "campaign_running", c.status === "active" ? `"${c.name}" is running, so adding someone would contact them right away. Pause it in Plutomis first, or pick a draft campaign.` : `"${c.name}" is ${c.status}. Pick a draft or paused campaign.`);
    if (!c.lead_sheet_id) throw new ExtensionError(409, "campaign_has_no_list", `"${c.name}" has no list yet. Open it in Plutomis and choose a list first.`);
    await assertNotFeedingActive(auth, c.lead_sheet_id);
    if (!lead.profile_url) throw new ExtensionError(409, "lead_has_no_profile", "This lead has no LinkedIn address, so it cannot be added to a campaign from here.");
    const result: any = await importCsvLeads(null, { lead_sheet_id: c.lead_sheet_id, rows: [{ profile_url: lead.profile_url, name: lead.name || "LinkedIn member" }] }, quietLog);
    if (!result?.success && !(Number(result?.duplicate_count ?? 0) > 0)) throw new ExtensionError(422, "import_failed", "This person could not be added to the campaign.");
    await recordImportRun({ workspaceId: auth.workspaceId, userId: auth.userId, leadSheetId: c.lead_sheet_id, source: "extension", status: "completed", counts: { rows_total: 1, created_count: result.created_count ?? 0, duplicate_count: result.duplicate_count ?? 0 }, feedsRunningCampaign: false });
    return { added: Number(result.created_count ?? 0) > 0, already_in_campaign: Number(result.created_count ?? 0) === 0, campaign: { id: c.id, name: c.name, status: c.status, path: `/campaigndetails?id=${c.id}` } };
}

export const NOTES_MAX = 5000;

export async function addLeadNote(auth: DeviceAuth, leadId: unknown, text: unknown, now = new Date()) {
    requireWrite(auth);
    const lead = await ownedLead(auth, leadId);
    const t = typeof text === "string" ? text.trim() : "";
    if (!t || t.length > 1000) throw new ExtensionError(400, "invalid_note", "Write a note of up to 1,000 characters.");
    const line = `${now.toISOString().slice(0, 10)}: ${t}`;
    const next = lead.notes ? `${lead.notes}\n${line}` : line;
    if (next.length > NOTES_MAX) throw new ExtensionError(409, "notes_full", "This lead's notes are full. Tidy them up in Plutomis first.");
    await execute(`UPDATE leads SET notes = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [next, lead.id, auth.workspaceId]);
    return { notes: next.slice(-2000) };
}

export function validPageUrl(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string" || raw.length > 2000) throw new ExtensionError(400, "invalid_url", "That page address is too long.");
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        throw new ExtensionError(400, "invalid_url", "That is not a page address.");
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new ExtensionError(400, "invalid_url", "Only web page addresses can be linked.");
    return u.toString();
}

/** A task in the Tasks feature, assigned to the person, with the page address in its description and the lead linked. */
export async function createExtensionTask(auth: DeviceAuth, body: any) {
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 300) throw new ExtensionError(400, "invalid_title", "Give the task a title (up to 300 characters).");
    const due = typeof body?.due_date === "string" && body.due_date ? body.due_date : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new ExtensionError(400, "invalid_due_date", "Pick a due date.");
    const url = validPageUrl(body?.url);
    const links: { type: "lead"; id: string }[] = [];
    if (body?.lead_id) {
        const lead = await ownedLead(auth, body.lead_id);
        links.push({ type: "lead", id: lead.id });
    }
    try {
        // the Tasks feature's own body schema, so the due date and the fields are read exactly as POST /api/v1/tasks reads them
        const parsed = createTaskBody.safeParse({
            title,
            ...(due ? { due_at: due } : {}),
            ...(url ? { description_md: `Page: <${url}>` } : {}),
            assignee_user_id: auth.userId,
            ...(links.length ? { links } : {}),
        });
        if (!parsed.success) throw new ExtensionError(400, "invalid_task", parsed.error.issues[0]?.message ?? "This task is not valid.");
        const task: any = await createAppTask({ workspaceId: auth.workspaceId, userId: auth.userId, role: auth.role }, parsed.data);
        return { id: task?.id ?? null, number: task?.number ?? null, title: task?.title ?? title, path: "/tasks" };
    } catch (err: any) {
        if (err instanceof TaskError) throw new ExtensionError(err.status, err.code, err.message);
        throw err;
    }
}

/** The person's own booking page in this workspace, if it is switched on. */
export async function ownBookingPath(auth: DeviceAuth): Promise<string | null> {
    const row = await queryOne<any>(`SELECT slug, is_enabled FROM booking_pages WHERE workspace_id = ? AND host_user_id = ?`, [auth.workspaceId, auth.userId]).catch(() => null);
    return row?.slug && Number(row.is_enabled) === 1 ? `/book/${row.slug}` : null;
}
