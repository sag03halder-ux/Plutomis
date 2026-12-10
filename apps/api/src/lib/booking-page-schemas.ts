/**
 * zod 3 schemas for the booking page settings and the public page routes (contract: routes/booking/pages.ts).
 * Everything the public can send is validated strictly here: unknown fields are errors, text has a length cap, zones are IANA ids.
 */
import { z } from "zod";
import { isValidEntityId } from "@plutomis/shared-constants";
import { isValidIanaTimeZone } from "../services/booking/tz.js";
import { normalizeEmail } from "../services/booking/common.js";

/** The accent is one of the app's own colour tokens, never a free colour. The page maps each name to a CSS variable. */
export const PAGE_ACCENTS = ["primary", "green", "amber", "slate"] as const;
export type PageAccent = (typeof PAGE_ACCENTS)[number];

/** Words that must not become a page address (they are routes, or would look official). */
export const RESERVED_SLUGS = new Set(["api", "app", "admin", "auth", "book", "booking", "bookings", "calendar", "invite", "login", "logout", "new", "settings", "signup", "static", "support", "www", "help", "billing", "plutomis"]);

/** The built-in generated covers (drawn by the page from the accent tokens, nothing is stored for them). */
export const COVER_PRESETS = ["waves", "grid", "dots", "blobs", "rays", "plain"] as const;
export type CoverPreset = (typeof COVER_PRESETS)[number];
export const LINK_KINDS = ["linkedin", "website", "x", "youtube", "other"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const PAGE_IMAGE_KINDS = ["photo", "cover", "logo"] as const;
export type PageImageKind = (typeof PAGE_IMAGE_KINDS)[number];
export const MAX_PAGE_LINKS = 4;
export const MAX_LINK_URL = 300;

/** True for an absolute https URL with a host, no credentials and no whitespace or control characters. Everything else (javascript:, data:, http:, ...) is refused. */
export function isSafeHttpsUrl(value: string): boolean {
    if (value.length === 0 || value.length > MAX_LINK_URL) return false;
    if (/[\s\u0000-\u001f\u007f<>"\\]/.test(value)) return false;
    if (!/^https:\/\//i.test(value)) return false;
    try {
        const u = new URL(value);
        return u.protocol === "https:" && u.hostname.includes(".") && u.username === "" && u.password === "";
    } catch {
        return false;
    }
}

export const PAGE_SLUG_MIN = 3;
export const PAGE_SLUG_MAX = 48;

export function slugProblem(slug: string): string | null {
    if (slug.length < PAGE_SLUG_MIN || slug.length > PAGE_SLUG_MAX) return `slug must be ${PAGE_SLUG_MIN} to ${PAGE_SLUG_MAX} characters`;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return "slug must be lowercase letters, digits and single dashes";
    if (RESERVED_SLUGS.has(slug)) return "That address is reserved";
    return null;
}

const entityId = z.string().refine((v) => isValidEntityId(v), "must be a valid id");
const tz = z.string({ required_error: "timezone is required", invalid_type_error: "timezone must be text" }).refine(isValidIanaTimeZone, "must be an IANA time zone id such as Europe/Berlin");
const isoInstant = (field: string) =>
    z
        .string({ required_error: `${field} is required`, invalid_type_error: `${field} must be an ISO date-time` })
        .refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)), `${field} must be an ISO date-time with a zone designator`);
const text = (field: string, max: number) => z.string({ invalid_type_error: `${field} must be text` }).trim().max(max, `${field} must be at most ${max} characters`);
/** A short key the page uses to name a meeting type: the meeting type's own slug. */
const typeKey = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "meeting_type must be a meeting type key").max(80);

export const pageFields = {
    slug: z.string().trim().toLowerCase().refine((v) => slugProblem(v) === null, (v) => ({ message: slugProblem(v.trim().toLowerCase()) ?? "slug is not valid" })),
    title: text("title", 120).nullable(),
    intro: text("intro", 1000).nullable(),
    accent: z.enum(PAGE_ACCENTS, { errorMap: () => ({ message: `accent must be one of ${PAGE_ACCENTS.join(", ")}` }) }),
    confirmation_message: text("confirmation_message", 1000).nullable(),
    headline: text("headline", 160).refine((v) => !/[\r\n]/.test(v), "headline must be one line").transform((v) => (v === "" ? null : v)).nullable(),
    about: text("about", 2000).transform((v) => (v === "" ? null : v)).nullable(),
    cover_preset: z.enum(COVER_PRESETS, { errorMap: () => ({ message: `cover_preset must be one of ${COVER_PRESETS.join(", ")}` }) }).nullable(),
    links: z
        .array(
            z
                .object({
                    kind: z.enum(LINK_KINDS, { errorMap: () => ({ message: `kind must be one of ${LINK_KINDS.join(", ")}` }) }),
                    url: z.string({ invalid_type_error: "url must be text" }).trim().max(MAX_LINK_URL, `url must be at most ${MAX_LINK_URL} characters`).refine(isSafeHttpsUrl, "url must be an https address"),
                })
                .strict(),
        )
        .max(MAX_PAGE_LINKS, `at most ${MAX_PAGE_LINKS} links`),
    meeting_type_ids: z.array(entityId).max(20, "at most 20 meeting types"),
    is_enabled: z.boolean(),
};

export const putPageBody = z
    .object({ workspace_id: z.string().max(255).optional(), user_id: z.string().min(1).max(255).optional(), ...pageFields, version: z.number().int().min(1).optional() })
    .partial()
    .strict();

/** Query of the image routes: an admin may name the host, and the page version the browser holds (a stale one is a 409). */
export const pageImageQuery = z.object({ workspace_id: z.string().max(255).optional(), user_id: z.string().min(1).max(255).optional(), version: z.coerce.number().int().min(1).optional() }).strict();
export const pageImageKindParam = z.enum(PAGE_IMAGE_KINDS, { errorMap: () => ({ message: `kind must be one of ${PAGE_IMAGE_KINDS.join(", ")}` }) });

export const slugCheckQuery = z.object({ workspace_id: z.string().max(255).optional(), slug: z.string().max(100), user_id: z.string().min(1).max(255).optional() }).strict();

// -- public ------------------------------------------------------------------------------------------------------------

export const publicSlugParam = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).min(PAGE_SLUG_MIN).max(PAGE_SLUG_MAX);

export const publicSlotsBody = z
    .object({ meeting_type: typeKey, from: isoInstant("from"), to: isoInstant("to"), attendee_timezone: tz })
    .strict();

export const publicPageBookBody = z
    .object({
        meeting_type: typeKey,
        slot_token: z.string().min(20).max(2000),
        starts_at: isoInstant("starts_at"),
        attendee_name: z.string().trim().min(1, "attendee_name is required").max(255),
        attendee_email: z
            .string({ required_error: "attendee_email is required", invalid_type_error: "must be an email address" })
            .transform((v, ctx) => {
                const e = normalizeEmail(v);
                if (!e) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be a valid email address" });
                return e ?? "";
            }),
        attendee_timezone: tz,
        notes: text("notes", 2000).nullish(),
        answers: z.record(z.string().max(100), z.string().max(2000)).optional(),
        /** the browser makes one per confirm click and reuses it on a retry */
        idempotency_key: z.string().min(8).max(100),
        /** a field real visitors never see: a filled value marks a script */
        website: z.string().max(200).optional(),
    })
    .strict();

export const manageTokenParam = z.string().length(67).regex(/^[A-Za-z0-9_-]+$/);
export const manageSlotsBody = z.object({ from: isoInstant("from"), to: isoInstant("to"), attendee_timezone: tz }).strict();
export const manageRescheduleBody = z.object({ starts_at: isoInstant("starts_at"), slot_token: z.string().min(20).max(2000) }).strict();
export const manageCancelBody = z.object({ reason: text("reason", 500).optional() }).strict();
