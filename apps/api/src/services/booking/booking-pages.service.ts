/**
 * Booking page settings (migration 52) and the public page flows built on the booking core.
 *
 * Settings (authenticated): one page per host. A member edits their own page, owner and admin anyone's. The slug is unique
 * across workspaces because the public URL (/book/<slug>) has no workspace in it. Meeting type ids are proven to be active types
 * of the same host in the same workspace.
 *
 * Public (no login): a page is found by slug alone; an unknown or switched-off slug is the same 404. Responses carry the host's
 * display name, the page text and the meeting types (named by their own slug), never an internal id or the host's email. A booking
 * made here is an anonymous booking (source booking_page): the visitor types their own email, so it counts as confirmed and the
 * calendar invite goes to it. Abuse controls: strict rate limits at the route, a honeypot field, a per-email daily cap, and the
 * booking core's signed slot tokens (a time that was not offered cannot be booked).
 * The visitor's own page (/m/<token>) moves or cancels a booking through the opaque manage token (manage-token.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { memberRefs } from "../tasks.service.js";
import { BookingError, fromDb, invalid, isDuplicateKey, isoOrNull, normalizeEmail, notFound, toDb, type BookingCtx } from "./common.js";
import { bookingIcs } from "./booking-ics.service.js";
import { cancelBooking, createBooking, loadBooking, rescheduleBooking, MAX_ATTENDEE_RESCHEDULES, shapeBooking } from "./bookings.service.js";
import { publicBookingView } from "./links.service.js";
import { parseManageToken, signManageToken } from "./manage-token.js";
import { loadMeetingType, type MeetingTypeRow } from "./meeting-types.service.js";
import { assertCanManageUser, assertWorkspaceMember, isAdminRole, loadHostSchedule, requireWriter } from "./schedules.service.js";
import { computeSlots, type SlotsResult } from "./slots.service.js";
import { MS } from "./tz.js";
import { slugProblem, PAGE_ACCENTS, COVER_PRESETS, LINK_KINDS, MAX_PAGE_LINKS, isSafeHttpsUrl, type PageImageKind } from "../../lib/booking-page-schemas.js";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";

// ---------------------------------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------------------------------

export type PageRow = {
    id: string;
    workspace_id: string;
    host_user_id: string;
    slug: string;
    title: string | null;
    intro: string | null;
    accent: string;
    confirmation_message: string | null;
    headline: string | null;
    about: string | null;
    cover_preset: string | null;
    photo_key: string | null;
    cover_key: string | null;
    logo_key: string | null;
    photo_v: number;
    cover_v: number;
    logo_v: number;
    links_json: string | null;
    meeting_type_ids_json: string | null;
    is_enabled: number;
    version: number;
    created_at: unknown;
    updated_at: unknown;
};

const idsOf = (row: PageRow): string[] => {
    try {
        const v = row.meeting_type_ids_json ? JSON.parse(row.meeting_type_ids_json) : [];
        return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
        return [];
    }
};

/** The stored links, defensively: only well formed https links of a known kind survive, at most four. */
export function linksOf(row: Pick<PageRow, "links_json">): { kind: string; url: string }[] {
    try {
        const v = row.links_json ? JSON.parse(row.links_json) : [];
        if (!Array.isArray(v)) return [];
        return v
            .filter((l) => l && (LINK_KINDS as readonly string[]).includes(l.kind) && typeof l.url === "string" && isSafeHttpsUrl(l.url))
            .slice(0, MAX_PAGE_LINKS)
            .map((l) => ({ kind: l.kind as string, url: l.url as string }));
    } catch {
        return [];
    }
}

export const IMAGE_COLUMNS: Record<PageImageKind, { key: "photo_key" | "cover_key" | "logo_key"; v: "photo_v" | "cover_v" | "logo_v" }> = {
    photo: { key: "photo_key", v: "photo_v" },
    cover: { key: "cover_key", v: "cover_v" },
    logo: { key: "logo_key", v: "logo_v" },
};

/** The relative public URL of one picture, or null when the page has none. The version makes the URL change with each upload or removal. */
export function imageUrlOf(row: PageRow, kind: PageImageKind): string | null {
    const col = IMAGE_COLUMNS[kind];
    return row[col.key] ? `/api/v1/booking/public/page/${row.slug}/image/${kind}?v=${Number(row[col.v] ?? 0)}` : null;
}

const coverOf = (row: PageRow) => (COVER_PRESETS as readonly string[]).includes(row.cover_preset ?? "") ? row.cover_preset : null;

/** The fields the page shows, identical for the host view and the public view. Never a key, an id or an email. */
function profileFields(row: PageRow) {
    return {
        headline: row.headline ?? null,
        about: row.about ?? null,
        cover_preset: coverOf(row),
        photo_url: imageUrlOf(row, "photo"),
        cover_url: imageUrlOf(row, "cover"),
        logo_url: imageUrlOf(row, "logo"),
        links: linksOf(row),
    };
}

export function shapePage(row: PageRow) {
    return {
        slug: row.slug,
        title: row.title,
        intro: row.intro,
        accent: PAGE_ACCENTS.includes(row.accent as any) ? row.accent : "primary",
        confirmation_message: row.confirmation_message,
        ...profileFields(row),
        meeting_type_ids: idsOf(row),
        is_enabled: Number(row.is_enabled) === 1,
        version: Number(row.version),
        host_user_id: row.host_user_id,
        path: `/book/${row.slug}`,
        updated_at: isoOrNull(row.updated_at),
    };
}

const slugify = (name: string) =>
    name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);

export async function getHostPage(ctx: BookingCtx, hostUserId: string) {
    await assertViewHost(ctx, hostUserId);
    const row = (await queryOne(`SELECT * FROM booking_pages WHERE workspace_id = ? AND host_user_id = ?`, [ctx.workspaceId, hostUserId])) as PageRow | null;
    const types = (await query(`SELECT id, name, slug, duration_min, is_active, link_only_url FROM meeting_types WHERE workspace_id = ? AND host_user_id = ? AND deleted_at IS NULL ORDER BY name LIMIT 100`, [ctx.workspaceId, hostUserId])) as any[];
    let suggested: string | null = null;
    if (!row) {
        const name = (await memberRefs([hostUserId])).get(hostUserId)?.name ?? "";
        const base = slugify(name) || "meet";
        for (const candidate of [base, `${base}-${hostUserId.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(-4)}`]) {
            if (!slugProblem(candidate) && (await slugIsFree(candidate, null))) {
                suggested = candidate;
                break;
            }
        }
    }
    return {
        page: row ? shapePage(row) : null,
        suggested_slug: suggested,
        meeting_types: types.map((t) => ({ id: t.id, name: t.name, slug: t.slug, duration_min: Number(t.duration_min), is_active: Number(t.is_active) === 1, link_only: !!t.link_only_url })),
    };
}

/** Viewers and members may read a page's settings only for themselves; owner and admin for anyone. */
async function assertViewHost(ctx: BookingCtx, hostUserId: string) {
    if (hostUserId === ctx.userId) return;
    if (!isAdminRole(ctx.role)) throw new BookingError(403, "forbidden", "You can only see your own booking page");
    await assertWorkspaceMember(ctx.workspaceId, hostUserId);
}

async function slugIsFree(slug: string, exceptWorkspaceHost: { workspaceId: string; hostUserId: string } | null): Promise<boolean> {
    const row = (await queryOne(`SELECT workspace_id, host_user_id FROM booking_pages WHERE slug = ?`, [slug])) as any;
    if (!row) return true;
    return !!exceptWorkspaceHost && row.workspace_id === exceptWorkspaceHost.workspaceId && row.host_user_id === exceptWorkspaceHost.hostUserId;
}

export async function checkSlug(ctx: BookingCtx, hostUserId: string, rawSlug: string): Promise<{ available: boolean; reason: string | null }> {
    await assertViewHost(ctx, hostUserId);
    const slug = rawSlug.trim().toLowerCase();
    const problem = slugProblem(slug);
    if (problem) return { available: false, reason: problem };
    const free = await slugIsFree(slug, { workspaceId: ctx.workspaceId, hostUserId });
    return { available: free, reason: free ? null : "That address is taken" };
}

export type PutPageInput = { slug?: string; title?: string | null; intro?: string | null; accent?: string; confirmation_message?: string | null; headline?: string | null; about?: string | null; cover_preset?: string | null; links?: { kind: string; url: string }[]; meeting_type_ids?: string[]; is_enabled?: boolean; version?: number };

export async function putHostPage(ctx: BookingCtx, hostUserId: string, input: PutPageInput) {
    requireWriter(ctx);
    await assertCanManageUser(ctx, hostUserId);
    const existing = (await queryOne(`SELECT * FROM booking_pages WHERE workspace_id = ? AND host_user_id = ?`, [ctx.workspaceId, hostUserId])) as PageRow | null;
    if (existing && input.version !== undefined && input.version !== Number(existing.version)) throw new BookingError(409, "stale", "This page was changed by someone else", { data: { page: shapePage(existing) } });
    if (!existing && !input.slug) throw invalid("slug", "slug is required to create the page");

    let ids: string[] | undefined;
    if (input.meeting_type_ids) {
        ids = [...new Set(input.meeting_type_ids)];
        for (const id of ids) {
            const mt = await loadMeetingType(ctx.workspaceId, id).catch(() => null);
            if (!mt || mt.host_user_id !== hostUserId || !Number(mt.is_active)) throw invalid("meeting_type_ids", "Every meeting type must be an active one of this host");
        }
    }
    const slug = input.slug ?? existing!.slug;
    if (input.slug) {
        const problem = slugProblem(slug);
        if (problem) throw invalid("slug", problem);
    }
    const enabling = input.is_enabled ?? (existing ? Number(existing.is_enabled) === 1 : false);
    try {
        if (!existing) {
            await execute(
                `INSERT INTO booking_pages (id, workspace_id, host_user_id, slug, title, intro, accent, confirmation_message, headline, about, cover_preset, links_json, meeting_type_ids_json, is_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [randomUUID(), ctx.workspaceId, hostUserId, slug, input.title ?? null, input.intro ?? null, input.accent ?? "primary", input.confirmation_message ?? null, input.headline ?? null, input.about ?? null, input.cover_preset ?? null, input.links && input.links.length > 0 ? JSON.stringify(input.links) : null, JSON.stringify(ids ?? []), enabling ? 1 : 0],
            );
        } else {
            const set: string[] = [];
            const params: unknown[] = [];
            const add = (col: string, v: unknown) => (set.push(`${col} = ?`), params.push(v));
            if (input.slug !== undefined) add("slug", slug);
            if (input.title !== undefined) add("title", input.title);
            if (input.intro !== undefined) add("intro", input.intro);
            if (input.accent !== undefined) add("accent", input.accent);
            if (input.confirmation_message !== undefined) add("confirmation_message", input.confirmation_message);
            if (input.headline !== undefined) add("headline", input.headline);
            if (input.about !== undefined) add("about", input.about);
            if (input.cover_preset !== undefined) add("cover_preset", input.cover_preset);
            if (input.links !== undefined) add("links_json", input.links.length > 0 ? JSON.stringify(input.links) : null);
            if (ids !== undefined) add("meeting_type_ids_json", JSON.stringify(ids));
            if (input.is_enabled !== undefined) add("is_enabled", input.is_enabled ? 1 : 0);
            if (set.length > 0) {
                const res = await execute(`UPDATE booking_pages SET ${set.join(", ")}, version = version + 1 WHERE workspace_id = ? AND host_user_id = ? AND version = ?`, [...params, ctx.workspaceId, hostUserId, existing.version] as any[]);
                if ((res.affectedRows ?? 0) === 0) throw new BookingError(409, "stale", "This page was changed by someone else");
            }
        }
    } catch (err: any) {
        if (isDuplicateKey(err)) throw new BookingError(409, "slug_taken", "That address is taken", { violations: undefined, data: { field: "slug" } });
        throw err;
    }
    const row = (await queryOne(`SELECT * FROM booking_pages WHERE workspace_id = ? AND host_user_id = ?`, [ctx.workspaceId, hostUserId])) as PageRow;
    return shapePage(row);
}

// ---------------------------------------------------------------------------------------------------------------------
// Public page
// ---------------------------------------------------------------------------------------------------------------------

/** The page row of an enabled slug whose host is still a member; anything else is the one public 404. */
export async function loadEnabledPage(slug: string): Promise<PageRow> {
    const page = (await queryOne(`SELECT * FROM booking_pages WHERE slug = ? AND is_enabled = 1`, [slug])) as PageRow | null;
    if (!page) throw notFound("Page");
    const members = await listWorkspaceMembers(null, page.workspace_id);
    if (!members.some((m) => m.user_id === page.host_user_id)) throw notFound("Page");
    return page;
}

async function loadPublicPage(slug: string): Promise<{ page: PageRow; hostName: string }> {
    const page = await loadEnabledPage(slug);
    const name = (await memberRefs([page.host_user_id])).get(page.host_user_id)?.name;
    return { page, hostName: name && name !== "Member" ? name : "Your host" };
}

async function publicTypes(page: PageRow): Promise<MeetingTypeRow[]> {
    const out: MeetingTypeRow[] = [];
    for (const id of idsOf(page)) {
        const mt = await loadMeetingType(page.workspace_id, id).catch(() => null);
        if (mt && Number(mt.is_active) === 1 && mt.host_user_id === page.host_user_id) out.push(mt);
    }
    return out;
}

const questionsOf = (mt: MeetingTypeRow): unknown[] => {
    try {
        const q = mt.questions_json ? JSON.parse(mt.questions_json) : [];
        return Array.isArray(q) ? q : [];
    } catch {
        return [];
    }
};

export async function publicPageView(slug: string) {
    const { page, hostName } = await loadPublicPage(slug);
    const types = await publicTypes(page);
    return {
        page: {
            title: page.title,
            intro: page.intro,
            accent: PAGE_ACCENTS.includes(page.accent as any) ? page.accent : "primary",
            host_name: hostName,
            ...profileFields(page),
        },
        meeting_types: types.map((mt) => ({
            key: mt.slug,
            name: mt.name,
            description: mt.description,
            duration_min: Number(mt.duration_min),
            location_kind: mt.location_kind,
            questions: questionsOf(mt),
            link_only_url: mt.link_only_url ?? null,
        })),
    };
}

async function pageAndType(slug: string, key: string) {
    const { page, hostName } = await loadPublicPage(slug);
    const mt = (await publicTypes(page)).find((t) => t.slug === key);
    if (!mt) throw notFound("Page");
    return { page, mt, hostName };
}

export const PUBLIC_MAX_RANGE_DAYS = 45;

function publicSlotsOut(result: SlotsResult) {
    return {
        mode: result.mode,
        link_only_url: result.mode === "link_only" ? result.url : null,
        provider_degraded: result.provider_degraded,
        attendee_timezone: result.mode === "slots" ? result.attendee_timezone : null,
        slots: result.slots.map((s) => ({ starts_at: s.starts_at, ends_at: s.ends_at, slot_token: s.slot_token, local: s.attendee_local })),
    };
}

export async function publicPageSlots(slug: string, input: { meeting_type: string; from: string; to: string; attendee_timezone: string }, now = Date.now()) {
    const { page, mt } = await pageAndType(slug, input.meeting_type);
    const from = Math.max(Date.parse(input.from), now - MS.DAY);
    const to = Date.parse(input.to);
    if (!(to > from)) throw invalid("to", "to must be after from");
    if (to - from > PUBLIC_MAX_RANGE_DAYS * MS.DAY) throw invalid("to", `The range may not exceed ${PUBLIC_MAX_RANGE_DAYS} days`);
    if (mt.link_only_url) return publicSlotsOut({ mode: "link_only", url: mt.link_only_url, slots: [], provider_degraded: false });
    if (!mt.host_user_id) return publicSlotsOut({ mode: "slots", slots: [], provider_degraded: false, host_timezone: null, attendee_timezone: input.attendee_timezone });
    return publicSlotsOut(await computeSlots({ workspaceId: page.workspace_id, host: mt.host_user_id, meetingType: mt, from, to, attendeeTimezone: input.attendee_timezone, now }));
}

export const DAILY_BOOKINGS_PER_EMAIL = 5;

export type PublicPageBookInput = {
    meeting_type: string;
    slot_token: string;
    starts_at: string;
    attendee_name: string;
    attendee_email: string;
    attendee_timezone: string;
    notes?: string | null;
    answers?: Record<string, string>;
    idempotency_key: string;
    website?: string;
};

/** What the visitor sees after booking: the core's public view with the manage token, an ICS path that needs no id, and the page's own message. */
async function visitorView(workspaceId: string, row: any, confirmationMessage: string | null) {
    const view = await publicBookingView(workspaceId, row);
    const { manage_token, ics_path: _ics, ...rest } = view;
    return { ...rest, ics_path: `/api/v1/booking/public/manage/${manage_token}/ics`, manage_token, confirmation_message: confirmationMessage };
}

export async function publicPageBook(slug: string, input: PublicPageBookInput, now = Date.now()) {
    const { page, mt, hostName: _host } = await pageAndType(slug, input.meeting_type);
    // a filled honeypot is a script: answer like a bad request, book nothing
    if (input.website && input.website.trim() !== "") throw invalid("request", "The request could not be accepted");
    if (!mt.host_user_id) throw notFound("Page");
    const email = normalizeEmail(input.attendee_email);
    if (!email) throw invalid("attendee_email", "attendee_email must be a valid email address");
    const key = `page:${page.id}:${createHash("sha256").update(input.idempotency_key).digest("hex").slice(0, 40)}`;

    const prior = (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND idempotency_key = ?`, [page.workspace_id, key])) as any;
    if (prior) return { booking: await visitorView(page.workspace_id, prior, page.confirmation_message), created: false };

    const recent = (await queryOne(`SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND source = 'booking_page' AND attendee_email = ? AND created_at > ?`, [page.workspace_id, email, toDb(now - MS.DAY)])) as any;
    if (Number(recent?.n ?? 0) >= DAILY_BOOKINGS_PER_EMAIL) throw new BookingError(429, "too_many_bookings", "Too many bookings were made with this email today. Try again tomorrow.");

    const result = await createBooking(
        page.workspace_id,
        {
            meetingTypeId: mt.id,
            startsAt: input.starts_at,
            attendeeName: input.attendee_name,
            attendeeEmail: email,
            // the visitor typed their own address into the form
            attendeeEmailConfirmed: true,
            attendeeTimezone: input.attendee_timezone,
            notes: input.notes,
            answers: input.answers,
            source: "booking_page",
            idempotencyKey: key,
            offeredSlotToken: input.slot_token,
            actor: { type: "contact", id: `page:${page.id}` },
        },
        { now },
    );
    const row = await loadBooking(page.workspace_id, result.booking.id);
    return { booking: await visitorView(page.workspace_id, row, page.confirmation_message), created: result.created };
}

// ---------------------------------------------------------------------------------------------------------------------
// The visitor's own page: move or cancel with the manage token
// ---------------------------------------------------------------------------------------------------------------------

async function loadManaged(token: unknown, now = Date.now()) {
    const parsed = parseManageToken(token, now);
    if (!parsed) throw notFound("Booking");
    const row = (await queryOne(`SELECT * FROM bookings WHERE id = ?`, [parsed.bookingId])) as any;
    if (!row) throw notFound("Booking");
    const mt = await loadMeetingType(row.workspace_id, row.meeting_type_id, { includeDeleted: true }).catch(() => null);
    if (!mt) throw notFound("Booking");
    return { row, mt, workspaceId: row.workspace_id as string };
}

const OPEN_STATUSES = ["pending", "confirmed", "needs_attention"];

export async function manageView(token: unknown, now = Date.now()) {
    const { row, mt, workspaceId } = await loadManaged(token, now);
    const view = await publicBookingView(workspaceId, row);
    const started = fromDb(row.starts_at) <= now;
    const open = OPEN_STATUSES.includes(row.status) && !started;
    const left = Math.max(MAX_ATTENDEE_RESCHEDULES - Number(row.reschedule_count), 0);
    const { manage_token: _m, ics_path: _i, ...rest } = view;
    return {
        booking: {
            ...rest,
            ics_path: `/api/v1/booking/public/manage/${String(token)}/ics`,
            can_cancel: open,
            can_reschedule: open && row.status !== "pending" && left > 0,
            reschedules_left: left,
            duration_min: Number(mt.duration_min),
        },
        meeting_type: { name: mt.name, duration_min: Number(mt.duration_min), location_kind: mt.location_kind },
    };
}

export async function manageSlots(token: unknown, input: { from: string; to: string; attendee_timezone: string }, now = Date.now()) {
    const { row, mt, workspaceId } = await loadManaged(token, now);
    if (!OPEN_STATUSES.includes(row.status) || fromDb(row.starts_at) <= now) throw new BookingError(409, "too_late", "This meeting can no longer be changed here");
    const from = Math.max(Date.parse(input.from), now);
    const to = Date.parse(input.to);
    if (!(to > from)) throw invalid("to", "to must be after from");
    if (to - from > PUBLIC_MAX_RANGE_DAYS * MS.DAY) throw invalid("to", `The range may not exceed ${PUBLIC_MAX_RANGE_DAYS} days`);
    if (mt.link_only_url || !row.host_user_id) throw new BookingError(409, "too_late", "This meeting can no longer be changed here");
    return publicSlotsOut(await computeSlots({ workspaceId, host: row.host_user_id, meetingType: mt, from, to, attendeeTimezone: input.attendee_timezone, now, excludeBookingId: row.id }));
}

export async function manageReschedule(token: unknown, input: { starts_at: string; slot_token: string }, now = Date.now()) {
    const { row, workspaceId } = await loadManaged(token, now);
    if (fromDb(row.starts_at) <= now) throw new BookingError(409, "too_late", "This meeting has already started");
    const result = await rescheduleBooking(workspaceId, row.id, { startsAt: input.starts_at, offeredSlotToken: input.slot_token, notifyAttendee: true, actor: { type: "contact", id: "attendee" } });
    const fresh = await loadBooking(workspaceId, row.id);
    return { booking: (await manageView(token, now)).booking, warnings: (result as any).warnings ?? [], status: shapeBooking(fresh).status };
}

export async function manageCancel(token: unknown, input: { reason?: string }, now = Date.now()) {
    const { row, workspaceId } = await loadManaged(token, now);
    if (fromDb(row.starts_at) <= now) throw new BookingError(409, "too_late", "This meeting has already started");
    await cancelBooking(workspaceId, row.id, { reason: input.reason, cancelledBy: "attendee", notifyAttendee: true, actor: { type: "contact", id: "attendee" } });
    return { booking: (await manageView(token, now)).booking };
}

export async function manageIcs(token: unknown, now = Date.now()) {
    const { row, workspaceId } = await loadManaged(token, now);
    return bookingIcs(workspaceId, row.id);
}

export { signManageToken };
