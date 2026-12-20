/**
 * "Save to Plutomis list" for a LinkedIn page: the extension sends ONLY the page address (it never scrolls, clicks or reads the page),
 * and the server imports through the EXISTING lead sheet import paths, with their caps and de-duplication:
 *   search_people  -> autoImportLeadsFromUrl  (the "LinkedIn URL search" list type, linkedin_url_search)
 *   post           -> autoImportPostEngagers  (the "Post engagers" list type; that path imports the post's REACTIONS)
 * Sales Navigator searches and lead lists, event attendees and company people pages are recognised but have no server import path
 * that takes their address today, so they are refused with a plain answer instead of a half-working import.
 *
 * Rules: the person presses Save (this IS their Import press); the import runs through one of THEIR active LinkedIn accounts in the
 * workspace; the size is capped like the app's own screens (importCap); a list an ACTIVE campaign reads is refused (anyone added would be
 * contacted at once); every press is written to import_runs and extension_page_saves.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import { classifyLinkedInUrl, SAVABLE_KINDS } from "../../lib/linkedin-page.js";
import { autoImportLeadsFromUrl } from "../auto-import-leads-from-url.service.js";
import { autoImportPostEngagers } from "../auto-import-post-engagers.service.js";
import { extractSocialIdFromPostUrl } from "../get-post-engagers.service.js";
import { campaignsFeedingList, recordImportRun } from "../import-runs.service.js";
import type { DeviceAuth } from "../meeting-notes/devices.service.js";
import { ExtensionError } from "./errors.js";
import { resolveTargetList } from "./people.service.js";

/** Per-run size cap of these imports: the same as the app's screens and Pluto (importCap in services/agent/suite/tools-copilot-build.ts; a test keeps them equal). */
export const PAGE_IMPORT_CAP = 800;

export type PageImporters = {
    urlSearch: (input: any, log: any) => Promise<any>;
    postEngagers: (input: any, log: any) => Promise<any>;
};
export const defaultImporters = (): PageImporters => ({
    urlSearch: (input, log) => autoImportLeadsFromUrl(null, input, log),
    postEngagers: (input, log) => autoImportPostEngagers(null, input, log),
});

const NOT_YET: Record<string, string> = {
    sales_search: "Sales Navigator searches cannot be saved from the browser yet. In Plutomis, make a Sales Navigator list with the same filters.",
    sales_list: "Sales Navigator lead lists cannot be saved from the browser yet.",
    event: "Event attendees cannot be saved yet.",
    company_people: "A company's people page cannot be saved yet. Use a LinkedIn people search with the company as a filter instead.",
};

/** One of the person's own LinkedIn accounts in this workspace that is active (the import runs through it). */
async function senderAccount(auth: DeviceAuth, requested: unknown) {
    const rows = await query<any>(`SELECT id, account_id, account_name, status, user_id FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ?) ORDER BY created_at ASC`, [auth.workspaceId, auth.userId]);
    const active = rows.filter((r: any) => r.status === "active" && r.account_id && !String(r.account_id).startsWith("pending"));
    if (typeof requested === "string" && requested) {
        const hit = active.find((r: any) => r.id === requested);
        if (!hit) throw new ExtensionError(404, "not_found", "That LinkedIn account was not found or is not connected");
        return hit;
    }
    if (!active.length) throw new ExtensionError(409, "no_linkedin_account", rows.length ? "Your LinkedIn account needs to be reconnected before Plutomis can import people." : "Connect your LinkedIn account first. Plutomis imports people through it.");
    return active[0];
}

export async function savePage(auth: DeviceAuth, body: any, importers: PageImporters = defaultImporters(), log: any = { info() {}, warn() {}, error() {} }) {
    if (auth.role === "viewer") throw new ExtensionError(403, "forbidden", "Viewers cannot change anything in this workspace");
    const page = classifyLinkedInUrl(body?.url);
    if (!page) throw new ExtensionError(400, "not_linkedin", "Open a LinkedIn page first.");
    if (NOT_YET[page.kind]) throw new ExtensionError(422, "page_not_supported_yet", NOT_YET[page.kind]!);
    if (!SAVABLE_KINDS.includes(page.kind)) throw new ExtensionError(422, "page_not_supported", "This LinkedIn page has no people to save. Open a people search or a post.");
    const cap = PAGE_IMPORT_CAP;
    const requested = Number(body?.target_count ?? 100);
    if (!Number.isInteger(requested) || requested < 1) throw new ExtensionError(400, "invalid_count", "Choose how many people to save.");
    const target = Math.min(requested, cap);
    const account = await senderAccount(auth, body?.linkedin_account_id);
    let socialId: string | null = null;
    if (page.kind === "post") {
        socialId = extractSocialIdFromPostUrl(page.url);
        if (!socialId) throw new ExtensionError(422, "page_not_supported", "This post address could not be read. Open the post itself and try again.");
    }
    const list = await resolveTargetList(
        auth,
        body,
        page.kind === "post" ? "post_engagers" : "linkedin_url_search",
        page.kind === "post" ? { linkedin_account_id: account.id, post_url: page.url, source_post_id: socialId } : { linkedin_account_id: account.id, search_url: page.url },
    );
    // the same check again right before starting (a campaign may have been started meanwhile)
    const feeding = await campaignsFeedingList(auth.workspaceId, list.id);
    if (feeding.some((c) => c.status === "active")) throw new ExtensionError(409, "list_feeds_active_campaign", "A campaign is running on this list. Pause it in Plutomis first, or choose another list.");
    let result: any;
    try {
        result = page.kind === "post"
            ? await importers.postEngagers({ target_count: target, account_id: account.id, social_id: socialId, lead_sheet_id: list.id }, log)
            : await importers.urlSearch({ target_count: target, search_params: { account_id: account.id, url: page.url }, lead_sheet_id: list.id }, log);
    } catch (err: any) {
        result = { success: false, error: String(err?.message ?? err).slice(0, 300) };
    }
    const ok = result?.success !== false;
    await recordImportRun({
        workspaceId: auth.workspaceId, userId: auth.userId, leadSheetId: list.id, source: page.kind === "post" ? "post_engagers" : "linkedin_url",
        status: ok ? "started" : "failed", counts: page.kind === "post" ? { created_count: result?.imported_count ?? null } : undefined,
        error: ok ? null : String(result?.error?.message ?? result?.error ?? "Import failed"), feedsRunningCampaign: false,
    }, log);
    await execute(`INSERT INTO extension_page_saves (id, workspace_id, user_id, device_id, page_kind, page_url, lead_sheet_id, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
        randomUUID(), auth.workspaceId, auth.userId, auth.deviceId, page.kind, page.url.slice(0, 2000), list.id, ok ? "started" : "failed",
    ]).catch(() => undefined);
    if (!ok) throw new ExtensionError(503, "import_failed", "Plutomis could not start this import. Open the list in Plutomis to see why.");
    return { started: true, kind: page.kind, target_count: target, capped: target < requested, cap, list: { id: list.id, name: list.name, path: `/lists/${list.id}`, created: list.created }, account: { id: account.id, name: account.account_name } };
}
