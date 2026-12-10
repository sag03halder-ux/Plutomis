/**
 * APP_URL may be a comma list ("https://app.plutomis.com,https://app.plutomis.com"): the FIRST address is the one the server writes into
 * links (emails, redirects, return URLs), and every listed address is an allowed browser origin (lib/cors-origin.ts, services/calendar/config.ts).
 * Until 2026-12-04 several places read the whole variable as one address, which a list would have turned into a broken link
 * (LinkedIn connect redirects, invitation emails, the connect-link page, calendar sign-in).
 */
const clean = (u: string) => u.trim().replace(/\/+$/, "");

/** Every address in APP_URL, trimmed, without trailing slashes. */
export function appUrlList(env: NodeJS.ProcessEnv = process.env): string[] {
    return String(env.APP_URL ?? "").split(",").map(clean).filter(Boolean);
}

/** The address links are built from: the first one in APP_URL, else `fallback`. */
export function primaryAppUrl(env: NodeJS.ProcessEnv = process.env, fallback = "http://localhost:3000"): string {
    return appUrlList(env)[0] ?? fallback;
}

/**
 * The origin of `candidate` when it is one of ours (listed in APP_URL), else null. Payment return addresses (Stripe Checkout success / cancel,
 * the customer portal's return) go only to our own app, never to an address a request names. With APP_URL unset (local development) any
 * valid URL's origin is accepted, as before.
 */
export function ownAppOrigin(candidate: unknown, env: NodeJS.ProcessEnv = process.env): string | null {
    let origin: string;
    try {
        origin = new URL(String(candidate ?? "")).origin;
    } catch {
        return null;
    }
    if (!origin || origin === "null") return null;
    const list = appUrlList(env);
    if (list.length === 0) return origin;
    return list.some((u) => { try { return new URL(u).origin === origin; } catch { return false; } }) ? origin : null;
}
