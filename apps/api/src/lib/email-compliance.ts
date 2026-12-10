/**
 * Cold-email compliance helpers (migration 221): the env flags, the signed unsubscribe token, the unsubscribe URL and the headers.
 *
 * Every flag defaults OFF; with none of them set the send path does no extra work and sends exactly what it sent before:
 *   EMAIL_UNSUBSCRIBE_ENABLED     List-Unsubscribe and List-Unsubscribe-Post headers on outgoing campaign email
 *   EMAIL_UNSUBSCRIBE_FOOTER      a plain unsubscribe link at the end of the text and HTML body (needs the above's URL and secret, not the flag itself)
 *   EMAIL_SUPPRESSION_ENFORCED    sendEmail skips an address that is suppressed on the email channel
 *   EMAIL_BOUNCE_TRACKING         record SMTP rejections and DSN bounce mails (ledger, suppression, email.bounced event)
 *   EMAIL_BOUNCE_AUTOPAUSE        pause a mailbox whose recent hard-bounce rate is over EMAIL_BOUNCE_PAUSE_RATE (needs tracking on)
 *   EMAIL_CONSENT_LEDGER          applyContactStop (bot stop handling) also writes the stop to consent_records + channel_suppressions for the lead's email,
 *                                 and the bot's suppression release lifts those rows again
 *   EMAIL_UNSUBSCRIBE_BLOCKS_INBOX  (only with EMAIL_SUPPRESSION_ENFORCED) an unsubscribe also blocks one-to-one inbox mail; default false
 *
 * No brand or domain is written here: the unsubscribe link is built from EMAIL_UNSUBSCRIBE_BASE_URL, else BETTER_AUTH_URL (the public https
 * address of this API, which is what a mail client must reach), and the token is signed with UNSUBSCRIBE_TOKEN_SECRET, else the same secrets the
 * booking links use. When the base URL or the secret is missing no header is added (a link that does not work is worse than none).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

type Env = NodeJS.ProcessEnv;

const on = (v: string | undefined) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

export const unsubscribeHeadersEnabled = (env: Env = process.env) => on(env.EMAIL_UNSUBSCRIBE_ENABLED);
export const unsubscribeFooterEnabled = (env: Env = process.env) => on(env.EMAIL_UNSUBSCRIBE_FOOTER);
export const suppressionEnforced = (env: Env = process.env) => on(env.EMAIL_SUPPRESSION_ENFORCED);
export const bounceTrackingEnabled = (env: Env = process.env) => on(env.EMAIL_BOUNCE_TRACKING);
export const bounceAutopauseEnabled = (env: Env = process.env) => on(env.EMAIL_BOUNCE_AUTOPAUSE);
export const consentLedgerMirrorEnabled = (env: Env = process.env) => on(env.EMAIL_CONSENT_LEDGER);
export const unsubscribeBlocksInbox = (env: Env = process.env) => on(env.EMAIL_UNSUBSCRIBE_BLOCKS_INBOX);

const num = (v: string | undefined, fallback: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

/** Auto-pause thresholds: a hard-bounce rate over `rate`, counted over the last `windowDays`, needs at least `minSent` send attempts before it counts. */
export function autopauseSettings(env: Env = process.env) {
    return {
        rate: num(env.EMAIL_BOUNCE_PAUSE_RATE, 0.05, 0.005, 1),
        minSent: Math.trunc(num(env.EMAIL_BOUNCE_PAUSE_MIN_SENT, 50, 5, 100000)),
        windowDays: Math.trunc(num(env.EMAIL_BOUNCE_WINDOW_DAYS, 7, 1, 90)),
    };
}

/** The bare, lowercase address of "Name <a@b.c>" or "a@b.c"; null when there is none. */
export function extractEmailAddress(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(raw);
    const v = (angle ? angle[1] : raw).trim().toLowerCase().replace(/^mailto:/, "");
    return /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/.test(v) && v.length <= 255 ? v : null;
}

export type UnsubscribeClaims = { w: string; e: string; a?: string; l?: string; c?: string };
const TOKEN_VERSION = "gp-unsub-v1";

function tokenSecret(env: Env): string | null {
    const s = env.UNSUBSCRIBE_TOKEN_SECRET || env.BETTER_AUTH_SECRET || env.JWT_SECRET || "";
    return s.length >= 16 ? s : null;
}

const mac = (secret: string, body: string) => createHmac("sha256", secret).update(`${TOKEN_VERSION}.${body}`).digest("base64url");

/** `<payload>.<mac>`: the claims are readable (it is the recipient's own address) but cannot be changed or made up without the secret. */
export function signUnsubscribeToken(claims: UnsubscribeClaims, env: Env = process.env): string | null {
    const secret = tokenSecret(env);
    if (!secret || !claims.w || !claims.e) return null;
    const body = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    return `${body}.${mac(secret, body)}`;
}

export function verifyUnsubscribeToken(token: unknown, env: Env = process.env): UnsubscribeClaims | null {
    const secret = tokenSecret(env);
    if (!secret || typeof token !== "string" || token.length > 1500) return null;
    const dot = token.indexOf(".");
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const given = Buffer.from(token.slice(dot + 1), "utf8");
    const expected = Buffer.from(mac(secret, body), "utf8");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
        if (!c || typeof c.w !== "string" || typeof c.e !== "string" || !c.w || !c.e) return null;
        return { w: c.w, e: c.e, ...(typeof c.a === "string" ? { a: c.a } : {}), ...(typeof c.l === "string" ? { l: c.l } : {}), ...(typeof c.c === "string" ? { c: c.c } : {}) };
    } catch {
        return null;
    }
}

/** The public https address of this API, no trailing slash; null when neither variable is set. */
export function unsubscribeBaseUrl(env: Env = process.env): string | null {
    const raw = (env.EMAIL_UNSUBSCRIBE_BASE_URL || env.BETTER_AUTH_URL || "").split(",")[0].trim().replace(/\/+$/, "");
    if (!raw) return null;
    try {
        const u = new URL(raw);
        return u.protocol === "https:" || u.protocol === "http:" ? raw : null;
    } catch {
        return null;
    }
}

export const UNSUBSCRIBE_PATH = "/api/v1/email/unsubscribe";

export function buildUnsubscribeUrl(claims: UnsubscribeClaims, env: Env = process.env): string | null {
    const base = unsubscribeBaseUrl(env);
    const token = base ? signUnsubscribeToken(claims, env) : null;
    return base && token ? `${base}${UNSUBSCRIBE_PATH}/${token}` : null;
}

export type SendCompliance = { headers: Record<string, string>; footerText: string; footerHtml: string };

/**
 * What to add to one outgoing email. Empty (nothing added) when both flags are off or the URL cannot be built.
 * `log` is told once per call, never per address.
 */
export function complianceForSend(claims: UnsubscribeClaims, env: Env = process.env, log?: any): SendCompliance | null {
    const wantHeaders = unsubscribeHeadersEnabled(env);
    const wantFooter = unsubscribeFooterEnabled(env);
    if (!wantHeaders && !wantFooter) return null;
    const url = buildUnsubscribeUrl(claims, env);
    if (!url) {
        log?.warn?.("[EMAIL_COMPLIANCE] Unsubscribe is switched on but there is no public base URL or token secret (EMAIL_UNSUBSCRIBE_BASE_URL / BETTER_AUTH_URL, UNSUBSCRIBE_TOKEN_SECRET): no unsubscribe link added");
        return null;
    }
    const escaped = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    return {
        headers: wantHeaders ? { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {},
        footerText: wantFooter ? `\n\n--\nIf you do not want to receive emails like this, unsubscribe: ${url}` : "",
        footerHtml: wantFooter ? `<p style="color:#6b7280;font-size:12px">If you do not want to receive emails like this, <a href="${escaped}">unsubscribe</a>.</p>` : "",
    };
}

const ANY_FLAG = ["EMAIL_UNSUBSCRIBE_ENABLED", "EMAIL_UNSUBSCRIBE_FOOTER", "EMAIL_SUPPRESSION_ENFORCED", "EMAIL_BOUNCE_TRACKING", "EMAIL_BOUNCE_AUTOPAUSE", "EMAIL_CONSENT_LEDGER"];
let secretWarned = false;
/**
 * Called once when the API is ready (routes/email-compliance/public.ts): with any EMAIL_* flag on and no UNSUBSCRIBE_TOKEN_SECRET, links are signed with
 * the auth secret, so rotating that secret would invalidate every unsubscribe link already sent.
 */
export function warnIfSecretFallback(env: Env = process.env, log?: any): boolean {
    if (secretWarned || !ANY_FLAG.some((k) => on(env[k])) || env.UNSUBSCRIBE_TOKEN_SECRET) return false;
    secretWarned = true;
    log?.warn?.("[EMAIL_COMPLIANCE] UNSUBSCRIBE_TOKEN_SECRET is not set: unsubscribe links are signed with the auth secret (BETTER_AUTH_SECRET / JWT_SECRET). Rotating that secret would invalidate every link already sent. Set UNSUBSCRIBE_TOKEN_SECRET to a separate value.");
    return true;
}
export const resetSecretWarning = () => { secretWarned = false; };
