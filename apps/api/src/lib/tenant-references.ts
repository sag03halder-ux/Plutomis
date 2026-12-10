/**
 * Tenant isolation beyond the `x-workspace-id` header.
 *
 * `verifyWorkspaceAccess` proves the caller may use the workspace in the header, but most handlers then read
 * `workspace_id`, `account_id`, `lead_sheet_id`, `campaign_id` ... from the query/body and trust them. Anyone could
 * send their own header together with someone else's ids and read, change, send from, or inject into another
 * tenant's data. These helpers close that in one place (the guard):
 *  - a workspace id in the query/body must be the workspace that was authorised;
 *  - any LinkedIn account, lead sheet or campaign id the request refers to must belong to that workspace.
 * Ids that match nothing are left alone (the handler answers "not found" as before).
 */
import { query, queryOne } from "@plutomis/db";
import { findAliasedAccount, isOwnRemovedReference, resolveLinkedInAccount, resolveReadFallbackAccount } from "./linkedin-account-lifecycle.js";
import { logSafeRequestUrl } from "./log-safe-url.js";

const WORKSPACE_KEYS = ["workspace_id", "workspaceId"];
const ACCOUNT_KEYS = ["account_id", "accountId", "linkedin_account_id", "linkedinAccountId"];
const ACCOUNT_LIST_KEYS = ["linkedin_account_ids", "linkedinAccountIds"];
const SHEET_KEYS = ["lead_sheet_id", "leadSheetId"];
const CAMPAIGN_KEYS = ["campaign_id", "campaignId"];

type Bag = Record<string, unknown> | undefined | null;

function isBag(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function asIds(value: unknown): string[] {
    const list = Array.isArray(value) ? value : [value];
    return list.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 128);
}

function collect(keys: string[], listKeys: string[], ...bags: Bag[]): string[] {
    const out = new Set<string>();
    for (const bag of bags) {
        if (!isBag(bag)) continue;
        for (const k of keys) asIds(bag[k]).forEach((id) => out.add(id));
        for (const k of listKeys) asIds(bag[k]).forEach((id) => out.add(id));
    }
    return [...out];
}

/** Workspace ids the request claims (query + body) that differ from the authorised one. */
export function mismatchedWorkspaceIds(authorised: string, queryBag: Bag, bodyBag: Bag): string[] {
    return collect(WORKSPACE_KEYS, [], queryBag, bodyBag).filter((id) => id !== authorised);
}

export type ForeignReference = "linkedin account" | "lead sheet" | "campaign";

/**
 * True when one of these ids is an earlier Unipile id (linkedin_account_aliases) of an account that is NOT in the authorised
 * workspace. The owner is the account row the alias points at (a row can move to another workspace, so its own workspace wins
 * over the one written on the alias); the alias's workspace only counts when that row is gone. Two plain lookups, no JOIN.
 */
async function aliasOfAnotherWorkspace(authorised: string, ids: string[]): Promise<boolean> {
    let aliases: Array<{ account_row_id: string; workspace_id: string | null }>;
    try {
        aliases = await query(
            `SELECT account_row_id, workspace_id FROM linkedin_account_aliases WHERE unipile_account_id IN (${ids.map(() => "?").join(",")})`,
            ids,
        );
    }
    catch {
        return false; // the history table is not there yet (migration 186), so the resolvers cannot map an old id either
    }
    if (!Array.isArray(aliases) || aliases.length === 0) return false;
    const rowIds = [...new Set(aliases.map((a) => a.account_row_id).filter(Boolean))];
    // guard: the owner of an alias, removed or not
    const owners = rowIds.length > 0
        ? await query(`SELECT id, workspace_id FROM linkedin_accounts WHERE id IN (${rowIds.map(() => "?").join(",")})`, rowIds)
        : [];
    const ownerOf = new Map<string, string | null>();
    for (const o of Array.isArray(owners) ? (owners as Array<{ id: string; workspace_id: string | null }>) : []) ownerOf.set(o.id, o.workspace_id);
    return aliases.some((a) => (ownerOf.has(a.account_row_id) ? ownerOf.get(a.account_row_id) : a.workspace_id) !== authorised);
}

/**
 * The first kind of referenced object that exists but belongs to a different workspace, or null.
 * Accounts are matched by their database id or their Unipile account id (both are used in requests).
 */
export async function findForeignReference(authorised: string, queryBag: Bag, bodyBag: Bag): Promise<ForeignReference | null> {
    const accountIds = collect(ACCOUNT_KEYS, ACCOUNT_LIST_KEYS, queryBag, bodyBag);
    if (accountIds.length > 0) {
        const marks = accountIds.map(() => "?").join(",");
        const rows = await query(
            `SELECT id, account_id, workspace_id FROM linkedin_accounts WHERE id IN (${marks}) OR account_id IN (${marks})`,
            [...accountIds, ...accountIds],
        );
        if (rows.some((r: { workspace_id: string | null }) => r.workspace_id !== authorised)) return "linkedin account";
        // An id no row has may be an EARLIER Unipile id (linkedin_account_aliases) of an account whose id changed on reconnect. The
        // resolvers map such an id to that account's current row, so an old id of another workspace's account is foreign too.
        const known = new Set<string>();
        for (const r of rows as Array<{ id?: string | null; account_id?: string | null }>) {
            if (r.id) known.add(r.id);
            if (r.account_id) known.add(r.account_id);
        }
        const unknown = accountIds.filter((id) => !known.has(id));
        if (unknown.length > 0 && (await aliasOfAnotherWorkspace(authorised, unknown))) return "linkedin account";
    }
    const sheetIds = collect(SHEET_KEYS, [], queryBag, bodyBag);
    if (sheetIds.length > 0) {
        const rows = await query(`SELECT workspace_id FROM lead_sheets WHERE id IN (${sheetIds.map(() => "?").join(",")})`, sheetIds);
        if (rows.some((r: { workspace_id: string | null }) => r.workspace_id !== authorised)) return "lead sheet";
    }
    const campaignIds = collect(CAMPAIGN_KEYS, [], queryBag, bodyBag);
    if (campaignIds.length > 0) {
        const rows = await query(`SELECT workspace_id FROM campaigns WHERE id IN (${campaignIds.map(() => "?").join(",")})`, campaignIds);
        if (rows.some((r: { workspace_id: string | null }) => r.workspace_id !== authorised)) return "campaign";
    }
    return null;
}

/**
 * Why a referenced object is not usable in the authorised workspace.
 *  - "foreign": it exists but belongs to another workspace;
 *  - "missing": no such object exists anywhere (or nothing of this workspace ever pointed at it);
 *  - "removed": a LinkedIn account that has no row any more, but whose id THIS workspace's own data still points at (or a
 *    removal record of this workspace names). Only ever said for the caller's own workspace, so it confirms nothing about
 *    other tenants: ids that exist elsewhere stay "foreign", and the answer to the caller for both "foreign" and "missing"
 *    is the same hidden 404. The reason only reaches the server log.
 */
export type UnownedReason = "foreign" | "missing" | "removed";
export type UnownedFinding = { kind: ForeignReference; reason: UnownedReason; ids: string[] };

/**
 * Every referenced object that is NOT in the authorised workspace, with the real reason (for the log and for the routes that
 * answer "removed" differently). The two hidden cases ("foreign", "missing") are deliberately indistinguishable to the caller, so
 * a route that opts in (see `hideForeignReferences`) answers one 404 for both and an id cannot be probed.
 */
export async function inspectUnownedReferences(authorised: string, queryBag: Bag, bodyBag: Bag): Promise<UnownedFinding[]> {
    const findings: UnownedFinding[] = [];
    const accountIds = collect(ACCOUNT_KEYS, ACCOUNT_LIST_KEYS, queryBag, bodyBag);
    if (accountIds.length > 0) {
        const marks = accountIds.map(() => "?").join(",");
        // guard: sees removed rows too, to tell "removed from your workspace" from "another workspace's" and "never existed"
        const rows = await query(
            `SELECT id, account_id, workspace_id, removed_at FROM linkedin_accounts WHERE id IN (${marks}) OR account_id IN (${marks})`,
            [...accountIds, ...accountIds],
        );
        const owned = new Set<string>();
        const ownRemoved = new Set<string>();
        const existing = new Set<string>();
        for (const r of rows) {
            const keys = [r.id, r.account_id].filter((v: string) => !!v);
            keys.forEach((k: string) => existing.add(k));
            if (r.workspace_id === authorised) keys.forEach((k: string) => (r.removed_at ? ownRemoved : owned).add(k));
        }
        const foreign: string[] = [];
        const removed: string[] = [];
        const missing: string[] = [];
        for (const id of accountIds) {
            if (owned.has(id)) continue;
            if (ownRemoved.has(id)) { removed.push(id); continue; }
            if (existing.has(id)) { foreign.push(id); continue; }
            // an earlier Unipile id of one of this workspace's accounts (see linkedin_account_aliases): live is fine, removed is "removed"
            const aliased = await findAliasedAccount(id, authorised);
            if (aliased) { if (aliased.removed_at) removed.push(id); continue; }
            // an id of an account deleted before rows were kept, that this workspace's data still points at
            if (await isOwnRemovedReference(authorised, id)) removed.push(id);
            else missing.push(id);
        }
        if (foreign.length) findings.push({ kind: "linkedin account", reason: "foreign", ids: foreign });
        if (missing.length) findings.push({ kind: "linkedin account", reason: "missing", ids: missing });
        if (removed.length) findings.push({ kind: "linkedin account", reason: "removed", ids: removed });
    }
    const unowned = async (kind: ForeignReference, table: string, ids: string[]) => {
        if (ids.length === 0) return;
        const rows = await query(`SELECT id FROM ${table} WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [authorised, ...ids]);
        const have = new Set(rows.map((r: { id: string }) => r.id));
        const bad = ids.filter((id) => !have.has(id));
        if (bad.length) findings.push({ kind, reason: "missing", ids: bad });
    };
    await unowned("lead sheet", "lead_sheets", collect(SHEET_KEYS, [], queryBag, bodyBag));
    await unowned("campaign", "campaigns", collect(CAMPAIGN_KEYS, [], queryBag, bodyBag));
    return findings;
}

/** The first kind of referenced object that is NOT in the authorised workspace (foreign, missing or removed), or null. */
export async function findUnownedReference(authorised: string, queryBag: Bag, bodyBag: Bag): Promise<ForeignReference | null> {
    const findings = await inspectUnownedReferences(authorised, queryBag, bodyBag);
    return findings[0]?.kind ?? null;
}

/**
 * Route config that makes the workspace guard answer "not found" (404) instead of "forbidden" (403) when a referenced
 * account, sheet or campaign belongs to another workspace, and also when it does not exist (findUnownedReference).
 * Use it on routes that send or read through LinkedIn, or whose handlers already answer 404 for a missing id.
 */
export const HIDE_FOREIGN_REFERENCES = { config: { hideForeignReferences: true } };

/** Opts every route registered after this call in the plugin into HIDE_FOREIGN_REFERENCES. Call it before the routes. */
export function hideForeignReferencesOnRoutes(fastify: any) {
    fastify.addHook("onRoute", (routeOptions: any) => {
        routeOptions.config = { ...routeOptions.config, ...HIDE_FOREIGN_REFERENCES.config };
    });
}

/** Ids a send/read route takes from the body. Anything left out is not checked. */
export type OwnedReferences = {
    leadId?: string | null;
    accountId?: string | null;
    campaignId?: string | null;
};

/** Set when a READ used another account than the one the request named (the one it named has no row any more). */
export type AccountResolution = { requested_account_id: string; resolved_account_id: string; reason: "removed" };

export type OwnershipResult =
    | { ok: true; account: any | null; lead: any | null; campaign: any | null; resolution: AccountResolution | null }
    | { ok: false; missing: "lead" | "linkedin account" | "campaign"; reason?: UnownedReason; requestedAccountId?: string };

export type OwnedOptions = {
    /**
     * READ routes only. When the named account has no row in the workspace but the workspace's own data says it was removed,
     * use the lead's current account (or the workspace's only account) instead and report it in `resolution`. SEND routes
     * never set this: they answer "removed" (409) and the person chooses the sender.
     */
    healDeadAccountFromLead?: boolean;
};

/**
 * Looks up every id the request names WITH the workspace from the verified request. An id that is missing or
 * belongs to another workspace is reported the same way, so the handler answers one 404 for both and never calls
 * Unipile or writes anything. The account may be given as the database id or the Unipile id (both are in use);
 * the returned `account.account_id` is the Unipile id.
 */
export async function resolveOwnedReferences(workspaceId: string, refs: OwnedReferences, opts: OwnedOptions = {}): Promise<OwnershipResult> {
    let account: any | null = null;
    let lead: any | null = null;
    let campaign: any | null = null;
    let resolution: AccountResolution | null = null;
    let leadLoaded = false;
    if (refs.accountId) {
        // the one resolver: our id, a current or earlier Unipile id, scoped to the workspace; it also finds removed rows
        const found = await resolveLinkedInAccount(workspaceId, refs.accountId);
        account = found && found.state !== "removed" ? found.row : null;
        if (!account) {
            // Not usable in this workspace. A removed row of this workspace (or, for accounts deleted before rows were kept, an id this
            // workspace's own data still points at) is "removed"; another workspace's id and an id nobody has stay the hidden "not found".
            const elsewhere = found ? null : await queryOne("SELECT id FROM linkedin_accounts WHERE id = ? OR account_id = ? LIMIT 1", [refs.accountId, refs.accountId]);
            const removed = found?.state === "removed" || (!elsewhere && (await isOwnRemovedReference(workspaceId, refs.accountId)));
            if (!removed) return { ok: false, missing: "linkedin account", reason: elsewhere ? "foreign" : "missing", requestedAccountId: refs.accountId };
            if (opts.healDeadAccountFromLead && refs.leadId) {
                lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [refs.leadId, workspaceId]);
                leadLoaded = true;
                if (!lead) return { ok: false, missing: "lead" };
                account = await resolveReadFallbackAccount(workspaceId, lead, refs.accountId);
                if (account) resolution = { requested_account_id: refs.accountId, resolved_account_id: account.id, reason: "removed" };
            }
            if (!account) return { ok: false, missing: "linkedin account", reason: "removed", requestedAccountId: refs.accountId };
        }
    }
    if (refs.leadId && !leadLoaded) {
        lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [refs.leadId, workspaceId]);
        if (!lead) return { ok: false, missing: "lead" };
    }
    if (refs.campaignId) {
        campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [refs.campaignId, workspaceId]);
        if (!campaign) return { ok: false, missing: "campaign" };
    }
    return { ok: true, account, lead, campaign, resolution };
}

const FIELD: Record<string, { field: string; label: string }> = {
    "lead": { field: "lead", label: "The lead" },
    "linkedin account": { field: "linkedin_account", label: "The LinkedIn account" },
    "campaign": { field: "campaign", label: "The campaign" },
    "lead sheet": { field: "lead_sheet", label: "The list" },
};

/**
 * The 404 body for an id that cannot be used in the caller's workspace. It names WHICH field of the request it is about and has its
 * own code (`reference_not_found`, not the generic `not_found`), so the app and the person can tell what to fix. Another workspace's id
 * and an id that does not exist get exactly this same body: the caller cannot probe ids. The real reason goes to the server log.
 */
export function notFoundBody(missing: string) {
    const f = FIELD[missing];
    // other kinds of record (an email reply ...) keep the plain shape
    if (!f) return { success: false, error: { code: "not_found", message: `${missing.charAt(0).toUpperCase()}${missing.slice(1)} not found` } };
    return { success: false, error: { code: "reference_not_found", field: f.field, message: `${f.label} in this request was not found in this workspace.` } };
}

/** Error code of the answer for an account of this workspace that was removed (HTTP 409). The app turns it into "choose an account". */
export const LINKEDIN_ACCOUNT_REMOVED = "linkedin_account_removed";

/**
 * The 409 body for a LinkedIn account that was removed from the caller's own workspace. It carries the id the caller sent (they
 * already know it) so the app can offer a replacement; it says nothing about any other workspace.
 */
export function accountRemovedBody(requestedAccountId?: string) {
    return {
        success: false,
        error: {
            code: LINKEDIN_ACCOUNT_REMOVED,
            message: "The LinkedIn account for this conversation was removed. Choose another account to continue.",
        },
        ...(requestedAccountId ? { requested_account_id: requestedAccountId } : {}),
    };
}

/**
 * Handler helper: resolves the references with the workspace from the verified request, or sends the error and returns null
 * (the handler then just returns, before any Unipile call or write). A foreign or missing id is the hidden 404; an account that
 * was removed from this workspace is a 409 with its own code. The real reason is always written to the server log.
 */
export async function ownedOrNotFound(request: any, reply: any, refs: OwnedReferences, opts: OwnedOptions = {}): Promise<(OwnershipResult & { ok: true }) | null> {
    const owned = await resolveOwnedReferences(request.workspace?.id, refs, opts);
    if (!owned.ok) {
        request.log?.warn?.(
            { event: "reference_not_usable", what: owned.missing, reason: owned.reason ?? "missing", requestedAccountId: owned.requestedAccountId, route: request.routeOptions?.url ?? logSafeRequestUrl(request) },
            "[TENANT] a referenced object could not be used",
        );
        if (owned.missing === "linkedin account" && owned.reason === "removed") {
            reply.code(409).send(accountRemovedBody(owned.requestedAccountId));
            return null;
        }
        reply.code(404).send(notFoundBody(owned.missing));
        return null;
    }
    if (owned.resolution) {
        request.log?.info?.({ event: "account_resolved", ...owned.resolution, route: request.routeOptions?.url ?? logSafeRequestUrl(request) }, "[TENANT] a removed account was replaced by the lead's current account for a read");
    }
    return owned;
}
