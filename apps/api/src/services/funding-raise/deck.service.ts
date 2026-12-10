/**
 * The Raise pitch deck (migration 115). One current deck per workspace, stored through the Files service (private R2 object under ws/<workspace_id>/,
 * the same size limit and the same tenant scoping as every other file) and shared through revocable, unguessable links.
 *
 *   - Validation is strict and decided here, on top of the Files allow-list: the extension (pdf or pptx), the content type the browser sent (the matching
 *     type, or application/octet-stream or none, which some browsers send for pptx) and the bytes (PDF starts with %PDF-, PPTX is a zip that holds
 *     ppt/presentation.xml). A renamed docx, a script, HTML or an empty file never gets in.
 *   - Every statement carries workspace_id from the verified request. A foreign id and a missing id are the same 404.
 *   - A link serves the CURRENT deck of its workspace, so a replaced deck is what the investor sees next time. Deleting the deck revokes every link.
 *   - Tracking is a count and a last-viewed time on the link. No IP, user agent or identity is stored.
 *   - Nothing here sends anything. The drafts are written in the web app and a person sends them.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { LIMITS } from "@plutomis/shared-constants";
import { CrmError, badRequest, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { FilesError, createFile, deleteFile, getFile, maxUploadBytes, openFileStream, type FileRow, type FilesContext } from "../files.service.js";
import { cleanFileName, extensionOf } from "../../lib/file-types.js";

export const DECK_TYPES = {
    pdf: { mime: "application/pdf", label: "PDF" },
    pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PowerPoint (.pptx)" },
} as const;
export type DeckKind = keyof typeof DECK_TYPES;
export const DECK_SOURCE_REF = "raise_deck";
export const MAX_LINKS = 1000;
/** A link made for one investor expires after this many days unless the founder picks another time. */
export const TARGET_LINK_DAYS = 30;
export const MAX_EXPIRY_DAYS = 365;
/** A link made for a lead is reused only while it still has this many days left, so a message sent late in a link's life never carries a link that dies within days. */
export const LEAD_LINK_MIN_DAYS_LEFT = 14;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** A deck is capped at 20 MB (the owner's rule). This sits BELOW the workspace Files limit; that limit is never changed. */
export const DECK_MAX_MB = 20;
export const deckMaxMb = () => Math.min(DECK_MAX_MB, LIMITS["files.max_upload_mb"].max);
export const deckLimits = () => ({ max_upload_mb: deckMaxMb(), kinds: Object.keys(DECK_TYPES) as DeckKind[] });

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

export interface DeckCheck { ok: true; kind: DeckKind; mime: string }
export type DeckRefusal = { ok: false; code: "empty" | "unsupported_type" | "content_type_mismatch" | "content_mismatch"; message: string };

const startsWithAscii = (b: Buffer, s: string) => b.length >= s.length && b.subarray(0, s.length).toString("latin1") === s;

/** Extension AND the browser's content type AND the bytes. Pure. */
export function checkDeckFile(rawName: string, clientMime: string | null | undefined, bytes: Buffer): DeckCheck | DeckRefusal {
    if (bytes.length === 0) return { ok: false, code: "empty", message: "The file is empty" };
    const ext = extensionOf(cleanFileName(rawName));
    const kind = (Object.keys(DECK_TYPES) as DeckKind[]).find((k) => k === ext);
    if (!kind) return { ok: false, code: "unsupported_type", message: "Upload your deck as a PDF or a PowerPoint (.pptx) file" };
    const mime = String(clientMime ?? "").split(";")[0]!.trim().toLowerCase();
    if (mime && mime !== "application/octet-stream" && mime !== DECK_TYPES[kind].mime)
        return { ok: false, code: "content_type_mismatch", message: `The file says it is ${mime}, which is not a ${DECK_TYPES[kind].label} file` };
    const bytesOk = kind === "pdf" ? startsWithAscii(bytes, "%PDF-") : startsWithAscii(bytes, "PK\x03\x04") && bytes.includes("ppt/presentation.xml");
    if (!bytesOk) return { ok: false, code: "content_mismatch", message: `The file content is not a ${DECK_TYPES[kind].label} file` };
    return { ok: true, kind, mime: DECK_TYPES[kind].mime };
}

export const newToken = () => randomBytes(32).toString("base64url");

// ---------------------------------------------------------------------------
// The deck
// ---------------------------------------------------------------------------

export interface DeckView { name: string; kind: DeckKind; mime: string; size_bytes: number; uploaded_at: string; uploaded_by: string | null }

function deckView(file: FileRow, row: any): DeckView {
    return {
        name: file.name,
        kind: extensionOf(file.name) === "pptx" ? "pptx" : "pdf",
        mime: file.mime,
        size_bytes: Number(file.size_bytes),
        uploaded_at: iso(row.updated_at ?? file.created_at) ?? "",
        uploaded_by: row.uploaded_by ?? file.uploaded_by ?? null,
    };
}

/** The current deck row and its live file, or null (no deck, or the file was deleted from the Files page). */
export async function currentDeck(workspaceId: string): Promise<{ row: any; file: FileRow } | null> {
    const row = await queryOne<any>("SELECT * FROM raise_decks WHERE workspace_id = ? LIMIT 1", [workspaceId]);
    if (!row) return null;
    const file = await getFile(workspaceId, String(row.file_id));
    return file ? { row, file } : null;
}

export async function getDeck(ctx: CrmContext): Promise<DeckView | null> {
    const d = await currentDeck(ctx.workspaceId);
    return d ? deckView(d.file, d.row) : null;
}

export function deckError(err: unknown): never {
    if (err instanceof FilesError) throw new CrmError(err.status, err.code, err.message);
    throw err;
}

export async function putDeck(ctx: CrmContext, files: FilesContext, input: { name: string; clientMime?: string | null; bytes: Buffer }): Promise<DeckView> {
    requireWrite(ctx);
    if (input.bytes.length > Math.min(maxUploadBytes(), deckMaxMb() * 1024 * 1024)) throw new CrmError(413, "too_large", `The deck is larger than ${deckMaxMb()} MB`);
    const check = checkDeckFile(input.name, input.clientMime, input.bytes);
    if (!check.ok) throw new CrmError(check.code === "empty" ? 400 : 415, check.code, check.message);
    const before = await queryOne<any>("SELECT file_id FROM raise_decks WHERE workspace_id = ? LIMIT 1", [ctx.workspaceId]);
    let file: FileRow;
    try {
        file = await createFile(files, { workspaceId: ctx.workspaceId, userId: ctx.userId, name: input.name, bytes: input.bytes, source: "upload", sourceRef: DECK_SOURCE_REF });
    } catch (err) {
        return deckError(err);
    }
    await execute(
        `INSERT INTO raise_decks (workspace_id, file_id, uploaded_by) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE file_id = VALUES(file_id), uploaded_by = VALUES(uploaded_by), updated_at = NOW(3)`,
        [ctx.workspaceId, file.id, ctx.userId],
    );
    // the replaced deck goes to the Files trash (purged after 30 days); this role check was made above, so the file-level one is passed
    if (before?.file_id && before.file_id !== file.id) await deleteFile(files, ctx.workspaceId, ctx.userId, "owner", String(before.file_id)).catch(() => undefined);
    const row = await queryOne<any>("SELECT * FROM raise_decks WHERE workspace_id = ? LIMIT 1", [ctx.workspaceId]);
    return deckView(file, row);
}

export async function deleteDeck(ctx: CrmContext, files: FilesContext): Promise<{ deleted: boolean; links_revoked: number }> {
    requireWrite(ctx);
    const row = await queryOne<any>("SELECT file_id FROM raise_decks WHERE workspace_id = ? LIMIT 1", [ctx.workspaceId]);
    if (!row) throw notFound("Deck");
    await deleteFile(files, ctx.workspaceId, ctx.userId, "owner", String(row.file_id)).catch((err) => {
        if (!(err instanceof FilesError && err.status === 404)) throw err; // already gone from the Files page
    });
    await execute("DELETE FROM raise_decks WHERE workspace_id = ?", [ctx.workspaceId]);
    const r = await execute("UPDATE raise_deck_links SET revoked_at = NOW(3) WHERE workspace_id = ? AND revoked_at IS NULL", [ctx.workspaceId]);
    return { deleted: true, links_revoked: Number(r.affectedRows ?? 0) };
}

/** The authenticated read of the bytes (the founder's own preview and download). */
export async function openDeck(ctx: CrmContext, files: FilesContext) {
    const d = await currentDeck(ctx.workspaceId);
    if (!d) throw notFound("Deck");
    try {
        return { file: d.file, upstream: await openFileStream(files, d.file) };
    } catch (err) {
        return deckError(err);
    }
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export type LinkStatus = "active" | "expired" | "revoked";
export interface DeckLink {
    id: string; token: string; path: string; label: string | null; target_id: string | null; status: LinkStatus;
    created_at: string; expires_at: string | null; revoked_at: string | null; view_count: number; last_viewed_at: string | null;
}

const LINK_COLUMNS = "id, workspace_id, token, label, target_id, created_at, expires_at, revoked_at, view_count, last_viewed_at, (expires_at IS NOT NULL AND expires_at <= NOW(3)) AS is_expired";
/** The page a visitor opens (a route of the web app). The web app adds its own origin. */
export const linkPath = (token: string) => `/deck/${token}`;

export function linkOf(r: any): DeckLink {
    const status: LinkStatus = r.revoked_at ? "revoked" : Number(r.is_expired) ? "expired" : "active";
    return {
        id: String(r.id), token: String(r.token), path: linkPath(String(r.token)), label: r.label ?? null, target_id: r.target_id ?? null, status,
        created_at: iso(r.created_at) ?? "", expires_at: iso(r.expires_at), revoked_at: iso(r.revoked_at), view_count: Number(r.view_count ?? 0), last_viewed_at: iso(r.last_viewed_at),
    };
}

export async function listLinks(ctx: CrmContext): Promise<DeckLink[]> {
    const rows = await query<any>(`SELECT ${LINK_COLUMNS} FROM raise_deck_links WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT 200`, [ctx.workspaceId]);
    return rows.map(linkOf);
}

/** Who a link is made for: a signed-in person (the founder) or null (the sender making a link for a lead at send time). Only the workspace scopes the rows. */
type LinkOwner = { workspaceId: string; userId: string | null };

const activeLinkCount = async (workspaceId: string) => Number((await queryOne<any>("SELECT COUNT(*) AS n FROM raise_deck_links WHERE workspace_id = ? AND revoked_at IS NULL", [workspaceId]))?.n ?? 0);

/** `exemptFromCap` is only for the ONE shared campaign link (see linkForLead): every other link, the founder's and the per-lead ones, counts against MAX_LINKS. */
async function insertLink(ctx: LinkOwner, input: { label: string | null; targetId: string | null; expiresInDays: number | null }, opts: { exemptFromCap?: boolean } = {}): Promise<DeckLink> {
    if (!opts.exemptFromCap && (await activeLinkCount(ctx.workspaceId)) >= MAX_LINKS) throw badRequest(`You have ${MAX_LINKS} active links. Revoke some before making more.`);
    const id = randomUUID();
    await execute(
        `INSERT INTO raise_deck_links (id, workspace_id, token, label, target_id, created_by, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ${input.expiresInDays === null ? "NULL" : "NOW(3) + INTERVAL ? DAY"})`,
        [id, ctx.workspaceId, newToken(), input.label, input.targetId, ctx.userId, ...(input.expiresInDays === null ? [] : [input.expiresInDays])],
    );
    return linkOf((await queryOne<any>(`SELECT ${LINK_COLUMNS} FROM raise_deck_links WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]))!);
}

export async function createLink(ctx: CrmContext, input: { label?: string | null; expires_in_days?: number | null }): Promise<DeckLink> {
    requireWrite(ctx);
    if (!(await currentDeck(ctx.workspaceId))) throw new CrmError(409, "no_deck", "Upload your deck first");
    return insertLink(ctx, { label: input.label?.trim() || null, targetId: null, expiresInDays: input.expires_in_days ?? null });
}

export async function revokeLink(ctx: CrmContext, id: string): Promise<DeckLink> {
    requireWrite(ctx);
    const r = await execute("UPDATE raise_deck_links SET revoked_at = COALESCE(revoked_at, NOW(3)) WHERE id = ? AND workspace_id = ?", [id, ctx.workspaceId]);
    if (!Number(r.affectedRows ?? 0)) throw notFound("Link");
    return linkOf((await queryOne<any>(`SELECT ${LINK_COLUMNS} FROM raise_deck_links WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]))!);
}

/**
 * The link for one pipeline target: the newest active link already made for it, else a new one that expires after TARGET_LINK_DAYS. Making the link is
 * the only thing this does; the message that carries it is a draft the founder reads and sends.
 */
export async function linkForTarget(ctx: CrmContext, targetId: string): Promise<{ link: DeckLink; created: boolean }> {
    requireWrite(ctx);
    // two plain lookups: the two tables can have different collations, so no JOIN
    const target = await queryOne<any>("SELECT id, fund_id FROM fundraising_targets WHERE id = ? AND workspace_id = ? AND source IS NOT NULL LIMIT 1", [targetId, ctx.workspaceId]);
    if (!target) throw notFound("Target");
    if (!(await currentDeck(ctx.workspaceId))) throw new CrmError(409, "no_deck", "Upload your deck first");
    const existing = await queryOne<any>(
        `SELECT ${LINK_COLUMNS} FROM raise_deck_links WHERE workspace_id = ? AND target_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW(3)) ORDER BY created_at DESC LIMIT 1`,
        [ctx.workspaceId, targetId],
    );
    if (existing) return { link: linkOf(existing), created: false };
    const fund = await queryOne<any>("SELECT name FROM vc_funds WHERE id = ? LIMIT 1", [target.fund_id]);
    return { link: await insertLink(ctx, { label: fund?.name ? String(fund.name).slice(0, 120) : null, targetId, expiresInDays: TARGET_LINK_DAYS }), created: true };
}

/** The label and the target_id marker of the shared campaign link (a pipeline target and a lead id are UUIDs, so this can never be one). */
export const SHARED_LINK_LABEL = "Shared campaign link";
export const SHARED_LINK_TARGET = "shared-campaign-link";

/**
 * The link for one LEAD of the Outreach suite, for the {{deck_link}} message variable. Called by the sender (no signed-in person, so there is no role check:
 * the sender only runs for a campaign a person started).
 *
 *   1. The newest active link already made for this lead (with at least LEAD_LINK_MIN_DAYS_LEFT days left) is reused.
 *   2. Else, under the cap, a new per-lead link that expires after TARGET_LINK_DAYS is made, labelled with the lead's name. This is the default.
 *   3. Else, when the workspace already has MAX_LINKS active links (the cap is NOT changed), the workspace's ONE shared campaign link is used so that large
 *      lists keep sending: the newest active shared link with at least LEAD_LINK_MIN_DAYS_LEFT days left, else a new one (30 days, renewed the same way).
 *      The shared link is the only link exempt from the cap and there is at most one live one per renewal, so it cannot grow. Its view count is
 *      aggregate (every lead that got it). `shared: true` tells the sender, which logs it and lists it as deck_link_shared.
 *
 * Tenant isolation: the lead is looked up WITH the workspace id and the deck is the workspace's own, so a lead of workspace A can only ever get a link to
 * workspace A's deck; a lead id of another workspace is "not found". Every lookup carries workspace_id.
 *
 * Why no migration: a lead's id is stored in raise_deck_links.target_id (a UUID from the leads table, never equal to a pipeline target id) and the shared link
 * uses the fixed marker SHARED_LINK_TARGET there. Migration 116 is taken by another change, and the column already exists, is indexed with workspace_id,
 * and is not shown anywhere in the app.
 *
 * Throws CrmError(404 "Lead") or CrmError(409 "no_deck").
 */
export async function linkForLead(workspaceId: string, leadId: string): Promise<{ link: DeckLink; created: boolean; shared: boolean }> {
    const lead = await queryOne<any>("SELECT id, name, first_name, last_name FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead) throw notFound("Lead");
    if (!(await currentDeck(workspaceId))) throw new CrmError(409, "no_deck", "Upload your deck first");
    const reusable = (target: string) => queryOne<any>(
        `SELECT ${LINK_COLUMNS} FROM raise_deck_links WHERE workspace_id = ? AND target_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW(3) + INTERVAL ? DAY) ORDER BY created_at DESC LIMIT 1`,
        [workspaceId, target, LEAD_LINK_MIN_DAYS_LEFT],
    );
    const own = await reusable(leadId);
    if (own) return { link: linkOf(own), created: false, shared: false };
    const owner = { workspaceId, userId: null };
    if ((await activeLinkCount(workspaceId)) < MAX_LINKS) {
        const name = String(lead.name || [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "").trim();
        return { link: await insertLink(owner, { label: name ? name.slice(0, 120) : null, targetId: leadId, expiresInDays: TARGET_LINK_DAYS }), created: true, shared: false };
    }
    const shared = await reusable(SHARED_LINK_TARGET);
    if (shared) return { link: linkOf(shared), created: false, shared: true };
    return { link: await insertLink(owner, { label: SHARED_LINK_LABEL, targetId: SHARED_LINK_TARGET, expiresInDays: TARGET_LINK_DAYS }, { exemptFromCap: true }), created: true, shared: true };
}

// ---------------------------------------------------------------------------
// The public side (no login): everything is keyed by the token, and every failure is the same "not found"
// ---------------------------------------------------------------------------

export interface PublicDeck { link_id: string; workspace_id: string; file: FileRow }

/** The deck behind a usable link, or null: unknown token, revoked, expired, no deck, or a workspace the suite is off for (checked by the caller). */
export async function resolveToken(token: string): Promise<PublicDeck | null> {
    if (!TOKEN_RE.test(token)) return null;
    const l = await queryOne<any>(`SELECT ${LINK_COLUMNS} FROM raise_deck_links WHERE token = ? LIMIT 1`, [token]);
    if (!l || l.revoked_at || Number(l.is_expired)) return null;
    const d = await currentDeck(String(l.workspace_id));
    return d ? { link_id: String(l.id), workspace_id: String(l.workspace_id), file: d.file } : null;
}

export async function recordView(linkId: string): Promise<void> {
    await execute("UPDATE raise_deck_links SET view_count = view_count + 1, last_viewed_at = NOW(3) WHERE id = ?", [linkId]);
}

export const publicMeta = (d: PublicDeck) => ({ name: d.file.name, kind: extensionOf(d.file.name) === "pptx" ? "pptx" : "pdf", size_bytes: Number(d.file.size_bytes), previewable: extensionOf(d.file.name) === "pdf" });
