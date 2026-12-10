/**
 * Normalisers for the channel identifiers of the contact graph (migration 226). Pure functions, no I/O, and no import from
 * crm-identifiers.ts (that file imports THIS one for the kind list, so the dependency only goes one way).
 *
 * One stable string per identifier, so the unique index on person_identifiers (workspace_id, kind, value_norm) recognises the same
 * person whatever shape the channel handed us:
 *  - x_handle, reddit_username: lowercase, no "@", no "u/", no profile URL (both networks treat names case-insensitively);
 *  - x_user_id: the numeric X user id (stable; a handle can be renamed);
 *  - facebook_psid, instagram_id: ids that are SCOPED, a page-scoped id means nothing outside its page. They are stored as
 *    "<scope>:<id>" (scope = the Facebook page id or the Instagram professional account id), so two pages' ids never collide;
 *  - WhatsApp numbers are plain E.164 and use the existing `phone` kind ("+" and digits), which is the point: the same person's
 *    phone from a CSV, a form and WhatsApp resolves to one record. `normaliseE164` is the strict form used for them.
 */

export const CHANNEL_ID_KINDS = ["facebook_psid", "instagram_id", "x_user_id", "x_handle", "reddit_username"] as const;
export type ChannelIdKind = (typeof CHANNEL_ID_KINDS)[number];

/** Kinds whose value only has meaning inside a scope (a Facebook page, an Instagram account). */
export const SCOPED_KINDS: readonly ChannelIdKind[] = ["facebook_psid", "instagram_id"];

export function isChannelKind(kind: unknown): kind is ChannelIdKind {
    return typeof kind === "string" && (CHANNEL_ID_KINDS as readonly string[]).includes(kind);
}

const MAX_NORM = 255;
// Meta ids are numeric strings; digits only keeps the ":" separator impossible to inject
const SCOPE_ID_RE = /^\d{1,32}$/;
const X_HANDLE_RE = /^[a-z0-9_]{1,15}$/;
const X_ID_RE = /^\d{1,25}$/;
const REDDIT_RE = /^[a-z0-9_-]{3,20}$/;

/** A string as is, or a number only when it is a safe integer: a larger one has already lost digits and must not become an id. */
function idString(v: unknown): string | null {
    if (typeof v === "string") return v;
    if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
    return null;
}

/** ASCII only, checked BEFORE lowercasing: toLowerCase folds U+212A (Kelvin sign) to "k" and would turn a lookalike into a real handle. */
const isAscii = (v: string) => /^[\x21-\x7e]+$/.test(v);

function safeDecode(v: string): string {
    try {
        return decodeURIComponent(v);
    } catch {
        return v;
    }
}

/** "@Jack", "twitter.com/Jack", "https://x.com/jack/status/1?s=20" -> "jack". Null when it is not a valid handle. */
export function normaliseXHandle(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let v = raw.trim();
    if (!v) return null;
    const url = v.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?([^/?#\s]+)/i);
    if (url) v = safeDecode(url[1]!);
    v = v.replace(/\/+$/, "").replace(/^@+/, "");
    if (!isAscii(v)) return null;
    v = v.toLowerCase();
    // routes of x.com that are not profiles
    if (url && ["home", "i", "intent", "search", "share", "hashtag", "explore", "settings", "login", "messages", "notifications"].includes(v)) return null;
    return X_HANDLE_RE.test(v) ? v : null;
}

export function normaliseXUserId(raw: unknown): string | null {
    const str = idString(raw);
    if (str === null) return null;
    const v = str.trim();
    return X_ID_RE.test(v) ? v.replace(/^0+(?=\d)/, "") : null;
}

/** "u/Spez", "/u/spez", "https://old.reddit.com/user/spez/" -> "spez". Null when it is not a valid Reddit name. */
export function normaliseRedditUsername(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let v = raw.trim();
    if (!v) return null;
    const url = v.match(/^(?:https?:\/\/)?(?:[a-z]+\.)?reddit\.com\/(?:u|user)\/([^/?#\s]+)/i);
    if (url) v = safeDecode(url[1]!);
    v = v.replace(/\/+$/, "").replace(/^\/?(?:u|user)\//i, "").replace(/^@+/, "");
    if (!isAscii(v)) return null;
    v = v.toLowerCase();
    return REDDIT_RE.test(v) ? v : null;
}

/** "<scope>:<id>" for a scoped Meta id; null when either part is not a plain numeric id. */
export function scopedValue(scope: unknown, id: unknown): string | null {
    const s = idString(scope);
    const i = idString(id);
    if (s === null || i === null) return null;
    const sc = s.trim();
    const ii = i.trim();
    if (!SCOPE_ID_RE.test(sc) || !SCOPE_ID_RE.test(ii)) return null;
    return `${sc}:${ii}`.length <= MAX_NORM ? `${sc}:${ii}` : null;
}

/** Parses a stored "<scope>:<id>" back. */
export function splitScoped(value: string): { scope: string; id: string } | null {
    const m = /^(\d{1,32}):(\d{1,32})$/.exec(value);
    return m ? { scope: m[1]!, id: m[2]! } : null;
}

/**
 * Strict E.164: "+" and 8 to 15 digits, the first not 0. "00" is read as "+". A number written without a prefix is only accepted when
 * `assumeInternational` says it already carries its country code (WhatsApp wa_id: "14155550123" means +14155550123).
 */
export function normaliseE164(raw: unknown, opts: { assumeInternational?: boolean } = {}): string | null {
    const str = idString(raw);
    if (str === null) return null;
    const t = str.trim();
    if (!t) return null;
    if (/[^\d\s()+.-]/.test(t)) return null;
    let digits = t.replace(/[^\d]/g, "");
    const plus = t.startsWith("+");
    if (!plus) {
        if (digits.startsWith("00")) digits = digits.slice(2);
        else if (!opts.assumeInternational) return null;
    }
    if (plus && t.indexOf("+", 1) !== -1) return null;
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/**
 * Normalise one channel identifier. For a scoped kind `raw` is the full "<scope>:<id>" (the form stored in value_norm); build it with
 * `scopedValue` from a scope and an id.
 */
export function normaliseChannelIdentifier(kind: ChannelIdKind, raw: unknown): string | null {
    switch (kind) {
        case "x_handle":
            return normaliseXHandle(raw);
        case "x_user_id":
            return normaliseXUserId(raw);
        case "reddit_username":
            return normaliseRedditUsername(raw);
        case "facebook_psid":
        case "instagram_id": {
            if (typeof raw !== "string") return null;
            const parts = splitScoped(raw.trim());
            return parts ? `${parts.scope}:${parts.id}` : null;
        }
    }
}
