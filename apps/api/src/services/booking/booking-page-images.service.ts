/**
 * The pictures of a booking page (migration 96): host photo, cover and company logo.
 *
 * Writes are the host's: the same ownership rules as the page settings (a member changes only their own page, owner and admin
 * anyone's in the workspace, a viewer nothing). The page is always looked up by workspace AND host, never by a client supplied id,
 * and the object key is generated here: `booking-pages/<page id>/<kind>-<n>-<random>.<ext>`. The file name, the declared type and
 * any key from the client are ignored; the type comes from the magic bytes (lib/booking-image.ts).
 *
 * Order of a change: put the new object, update the row (compare-and-set on the picture's version, and on the page version when the
 * browser sent one), then delete the previous object. A lost race deletes the object it just wrote and answers 409 `stale`. A
 * failed delete of the old object is logged and leaves an orphan, never a broken page.
 *
 * Reads are public (the page is public): the image of an enabled page streams from R2 with locked-down headers. A page that is off,
 * an unknown slug and a page without that picture are the same 404.
 */
import { randomBytes } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { r2DeleteObject, r2GetObject, r2PutObject, type R2Config } from "../../lib/r2-sign.js";
import { checkPageImage, EXT_OF_MIME, MIME_OF_EXT } from "../../lib/booking-image.js";
import type { PageImageKind } from "../../lib/booking-page-schemas.js";
import { BookingError, notFound, type BookingCtx } from "./common.js";
import { assertCanManageUser } from "./schedules.service.js";
import { IMAGE_COLUMNS, loadEnabledPage, shapePage, type PageRow } from "./booking-pages.service.js";

const storageUnavailable = () => new BookingError(503, "storage_unavailable", "Image storage is not configured");

async function loadOwnPage(ctx: BookingCtx, hostUserId: string): Promise<PageRow> {
    await assertCanManageUser(ctx, hostUserId);
    const row = (await queryOne(`SELECT * FROM booking_pages WHERE workspace_id = ? AND host_user_id = ?`, [ctx.workspaceId, hostUserId])) as PageRow | null;
    if (!row) throw new BookingError(409, "page_required", "Save your booking page before adding pictures");
    return row;
}

const prefixOf = (page: Pick<PageRow, "id">) => `booking-pages/${page.id}/`;

/** Only objects under this page's own prefix are ever deleted, whatever the row says. */
async function deleteOld(r2: R2Config, page: PageRow, key: string | null | undefined, log?: any) {
    if (!key || !key.startsWith(prefixOf(page))) return;
    const ok = await r2DeleteObject(r2, key).catch(() => false);
    if (!ok) log?.warn?.({ page: page.id }, "[booking-page-images] could not delete the previous object");
}

type ImageInput = { r2: R2Config | null | undefined; version?: number };

/** Pre-checks that need no bytes, so a refused caller never makes the server buffer a file. */
export async function prepareImageChange(ctx: BookingCtx, hostUserId: string, input: ImageInput) {
    const page = await loadOwnPage(ctx, hostUserId);
    if (!input.r2) throw storageUnavailable();
    if (input.version !== undefined && input.version !== Number(page.version)) throw staleError(page);
    return page;
}

const staleError = (page: PageRow) => new BookingError(409, "stale", "This page was changed by someone else", { data: { page: shapePage(page) } });

export async function setHostPageImage(ctx: BookingCtx, hostUserId: string, kind: PageImageKind, bytes: Buffer, input: ImageInput) {
    const page = await prepareImageChange(ctx, hostUserId, input);
    const check = checkPageImage(kind, bytes);
    if (!check.ok) {
        if (check.reason === "too_large") throw new BookingError(413, "too_large", check.message);
        if (check.reason === "unsupported_type") throw new BookingError(415, "unsupported_type", check.message);
        if (check.reason === "dimensions") throw new BookingError(400, "image_dimensions", check.message, { violations: [{ field: "file", message: check.message }] });
        throw new BookingError(400, "invalid_image", check.message, { violations: [{ field: "file", message: check.message }] });
    }
    const r2 = input.r2!;
    const col = IMAGE_COLUMNS[kind];
    const oldKey = page[col.key];
    const oldV = Number(page[col.v] ?? 0);
    const key = `${prefixOf(page)}${kind}-${oldV + 1}-${randomBytes(6).toString("hex")}.${EXT_OF_MIME[check.mime]}`;
    await r2PutObject(r2, key, bytes, check.mime);
    let affected = 0;
    try {
        const res = await execute(
            `UPDATE booking_pages SET ${col.key} = ?, ${col.v} = ${col.v} + 1, version = version + 1 WHERE id = ? AND workspace_id = ? AND host_user_id = ? AND ${col.v} = ? AND version = ?`,
            [key, page.id, ctx.workspaceId, hostUserId, oldV, page.version],
        );
        affected = res.affectedRows ?? 0;
    } catch (err) {
        await r2DeleteObject(r2, key).catch(() => false);
        throw err;
    }
    if (affected === 0) {
        await r2DeleteObject(r2, key).catch(() => false);
        const fresh = (await queryOne(`SELECT * FROM booking_pages WHERE id = ?`, [page.id])) as PageRow | null;
        throw fresh ? staleError(fresh) : notFound("Page");
    }
    await deleteOld(r2, page, oldKey, ctx.log);
    const row = (await queryOne(`SELECT * FROM booking_pages WHERE id = ?`, [page.id])) as PageRow;
    return shapePage(row);
}

export async function removeHostPageImage(ctx: BookingCtx, hostUserId: string, kind: PageImageKind, input: ImageInput) {
    const page = await loadOwnPage(ctx, hostUserId);
    if (input.version !== undefined && input.version !== Number(page.version)) throw staleError(page);
    const col = IMAGE_COLUMNS[kind];
    const oldKey = page[col.key];
    if (!oldKey) return shapePage(page); // nothing to remove: not an error, nothing changes
    const res = await execute(
        `UPDATE booking_pages SET ${col.key} = NULL, ${col.v} = ${col.v} + 1, version = version + 1 WHERE id = ? AND workspace_id = ? AND host_user_id = ? AND ${col.v} = ? AND version = ?`,
        [page.id, ctx.workspaceId, hostUserId, Number(page[col.v] ?? 0), page.version],
    );
    if ((res.affectedRows ?? 0) === 0) {
        const fresh = (await queryOne(`SELECT * FROM booking_pages WHERE id = ?`, [page.id])) as PageRow | null;
        throw fresh ? staleError(fresh) : notFound("Page");
    }
    if (input.r2) await deleteOld(input.r2, page, oldKey, ctx.log);
    const row = (await queryOne(`SELECT * FROM booking_pages WHERE id = ?`, [page.id])) as PageRow;
    return shapePage(row);
}

/** The bytes of one public picture. Every way of not having it is the same not found. */
export async function openPublicPageImage(slug: string, kind: PageImageKind, r2: R2Config | null | undefined) {
    const page = await loadEnabledPage(slug);
    const key = page[IMAGE_COLUMNS[kind].key];
    if (!key || !key.startsWith(prefixOf(page)) || !r2) throw notFound("Page");
    const mime = MIME_OF_EXT[key.slice(key.lastIndexOf(".") + 1)];
    if (!mime) throw notFound("Page");
    const upstream = await r2GetObject(r2, key);
    if (upstream.status === 404 || upstream.status === 403) throw notFound("Page");
    if (!upstream.ok || !upstream.body) throw new BookingError(503, "storage_error", "The image could not be loaded");
    const length = upstream.headers.get("content-length");
    return { body: upstream.body, mime, length: length && /^\d+$/.test(length) ? length : null };
}
