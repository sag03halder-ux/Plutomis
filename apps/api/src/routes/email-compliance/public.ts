/**
 * Public unsubscribe endpoints (no login: the recipient of a cold email has none). The token in the URL is signed (lib/email-compliance.ts).
 *
 *   GET  /api/v1/email/unsubscribe/<token>   a small confirm page. It changes nothing: mail scanners and link previews fetch links, so a GET must
 *                                           never unsubscribe anyone.
 *   POST /api/v1/email/unsubscribe/<token>   unsubscribes. This is what the confirm page's button posts and what a mail client posts for RFC 8058
 *                                           one-click (`List-Unsubscribe=One-Click`, form-encoded, sometimes with a different content type).
 *
 * Registered from routes/webhooks/index.ts (another public, unauthenticated plugin), so it needs no line in server.ts.
 */
import { warnIfSecretFallback } from "../../lib/email-compliance.js";
import { claimsFromToken, maskEmail, processUnsubscribe } from "../../services/email-unsubscribe.service.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const page = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>` +
    `<style>body{font-family:system-ui,sans-serif;max-width:30rem;margin:12vh auto;padding:0 1.25rem;color:#111827}button{font:inherit;padding:.6rem 1.1rem;border:0;border-radius:.5rem;background:#111827;color:#fff;cursor:pointer}p{line-height:1.5}</style></head>` +
    `<body><h1 style="font-size:1.25rem">${esc(title)}</h1>${body}</body></html>`;

const headers = (reply: any) =>
    reply
        .header("content-type", "text/html; charset=utf-8")
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");

const emailCompliancePublicRoutes = async (fastify: any) => {
    fastify.addHook("onReady", async () => {
        warnIfSecretFallback(process.env, fastify.log);
    });
    // RFC 8058 posts application/x-www-form-urlencoded; some senders use another type or none. The body is never needed: the URL is the proof.
    fastify.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4 * 1024 }, (_req: any, body: any, done: any) => done(null, body));
    fastify.addContentTypeParser("*", { parseAs: "string", bodyLimit: 4 * 1024 }, (_req: any, body: any, done: any) => done(null, body));

    // A wildcard, not `:token`: Fastify refuses a path parameter longer than 100 characters (maxParamLength) and a token that names the
    // address, mailbox, lead and campaign is longer than that.
    fastify.get("/api/v1/email/unsubscribe/*", async (request: any, reply: any) => {
        const claims = claimsFromToken(request.params["*"]);
        if (!claims) return headers(reply).code(404).send(page("This link is not valid", "<p>The unsubscribe link is incomplete or has been changed. Please use the link in the original email.</p>"));
        return headers(reply).send(
            page("Unsubscribe", `<p>Stop emails to <strong>${esc(maskEmail(claims.e))}</strong>?</p><form method="post" action=""><input type="hidden" name="confirm" value="1"><button type="submit">Unsubscribe</button></form>`),
        );
    });

    fastify.post("/api/v1/email/unsubscribe/*", async (request: any, reply: any) => {
        const out = await processUnsubscribe(request.params["*"], {
            via: /(^|&)confirm=1(&|$)/.test(typeof request.body === "string" ? request.body : "") ? "confirm_page" : "one_click",
            ip: request.ip ?? null,
            userAgent: request.headers?.["user-agent"] ?? null,
            log: fastify.log,
        });
        if (!out.ok) return headers(reply).code(404).send(page("This link is not valid", "<p>The unsubscribe link is incomplete or has been changed. Please use the link in the original email.</p>"));
        return headers(reply).send(page("You are unsubscribed", `<p><strong>${esc(maskEmail(out.email))}</strong> will not receive further emails from this sender.</p>`));
    });
};
export default emailCompliancePublicRoutes;
