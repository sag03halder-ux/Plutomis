/**
 * Per-organization branding, custom domain, and SMTP CRUD.
 * Replaces routes/brand/index.ts.
 *
 * Phase 2: GET only (read-only org endpoints).
 * Phase 5: PUT (brand CRUD) + POST verify-domain (DNS check + Caddy cert).
 *
 * Routes:
 *   GET  /api/v1/brand                   — public, resolves by Host or session
 *   PUT  /api/v1/brand                   — authenticated, gated on org admin/owner
 *   POST /api/v1/brand/verify-domain     — authenticated, triggers DNS + Caddy cert
 */
import { requestIp } from "../../lib/geo.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { queryOne, execute } from "@plutomis/db";
import * as crypto from "node:crypto";
import * as dns from "node:dns";
import { canEditBrand, canUseWhitelabel, resolveActiveOrgId } from "../../lib/org-access.js";
import { brandOrgForUser } from "../../lib/brand-resolution.js";
import { appUrlList } from "../../lib/app-url.js";
function mapOrgToBrand(org) {
    // Default app_name to the org's name (e.g. "Plutomis") when the org hasn't
    // set a custom app_name. This keeps the title consistent with the org name
    // for default-branded orgs. Anonymous users see "Welcome to" (HARDCODED_FALLBACK).
    const appName = (org.app_name ?? org.appName ?? org.name ?? "Welcome to");
    const logoId = (org.logo_id ?? org.logoId ?? null);
    const faviconId = (org.favicon_id ?? org.faviconId ?? null);
    const primaryColor = (org.primary_color ?? org.primaryColor ?? "#6366f1");
    const accentColor = (org.accent_color ?? org.accentColor ?? "#8b5cf6");
    const authLogoId = (org.auth_logo_id ?? org.authLogoId ?? null);
    const authAbstractId = (org.auth_abstract_id ?? org.authAbstractId ?? null);
    const termsUrl = (org.terms_url ?? org.termsUrl ?? null);
    const privacyUrl = (org.privacy_url ?? org.privacyUrl ?? null);
    const customDomain = (org.custom_domain ?? org.customDomain ?? null);
    const domainSslStatus = (org.domain_ssl_status ?? org.domainSslStatus ?? "none");
    return {
        app_name: appName,
        logo_id: logoId,
        favicon_id: faviconId,
        primary_color: primaryColor,
        accent_color: accentColor,
        auth_logo_id: authLogoId,
        auth_abstract_id: authAbstractId,
        terms_url: termsUrl,
        privacy_url: privacyUrl,
        custom_domain: customDomain,
        domain_ssl_status: domainSslStatus,
    };
}
const HARDCODED_FALLBACK = {
    id: "default",
    app_name: "Welcome to",
    logo_id: null,
    favicon_id: null,
    primary_color: "#6366f1",
    accent_color: "#8b5cf6",
    auth_logo_id: null,
    auth_abstract_id: null,
    terms_url: null,
    privacy_url: null,
    custom_domain: null,
    domain_ssl_status: "none",
};
/**
 * Brand fields are ALL behind the whitelabel add-on ($100/month).
 * Free orgs see the HARDCODED_FALLBACK ("Welcome to") and have no
 * editable branding at all. PUT /api/v1/brand rejects with 403
 * `upgradable` for any field on a free org.
 *
 * The whitelabel addon lives on user_profiles (per-user, like seats).
 * organizations.plan is the denormalized feature-access state, kept in
 * sync by the Stripe webhook. See docs/WHITELABEL_UPGRADE_FLOW.md.
 */
const WHITELABEL_ONLY_FIELDS = [
    // Free fields were: app_name, colors, logos, terms, privacy.
    // Now everything is whitelabel-only.
    "app_name",
    "logo_id",
    "favicon_id",
    "primary_color",
    "accent_color",
    "auth_logo_id",
    "auth_abstract_id",
    "terms_url",
    "privacy_url",
    "custom_domain",
    "from_email",
    "from_name",
    "smtp_host",
    "smtp_port",
    "smtp_secure",
    "smtp_user",
    "smtp_pass",
];
const updateBrandSchema = z.object({
    organization_id: z.string().uuid().optional(),
    app_name: z.string().max(255).optional(),
    logo_id: z.string().max(255).optional().nullable(),
    favicon_id: z.string().max(255).optional().nullable(),
    primary_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    auth_logo_id: z.string().max(255).optional().nullable(),
    auth_abstract_id: z.string().max(255).optional().nullable(),
    terms_url: z.union([z.string().url().max(500), z.literal("")]).optional().nullable(),
    privacy_url: z.union([z.string().url().max(500), z.literal("")]).optional().nullable(),
    custom_domain: z.string().max(255).optional().nullable(),
    from_email: z.string().email().max(255).optional().nullable(),
    from_name: z.string().max(255).optional().nullable(),
    smtp_host: z.string().max(255).optional().nullable(),
    smtp_port: z.string().max(10).optional().nullable(),
    smtp_secure: z.union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0"), z.boolean()]).optional().nullable(),
    smtp_user: z.string().max(255).optional().nullable(),
    smtp_pass: z.string().max(255).optional().nullable(),
});
const setCustomDomainSchema = z.object({
    organization_id: z.string().uuid(),
    custom_domain: z.string().min(3).max(255).regex(/^[a-z0-9.-]+$/i),
});
/** Platform hosts (and everything under the platform's zones) are never available as a customer custom domain. */
const RESERVED_ZONES = ["plutomis.com"];
export function isReservedDomain(domain: string): boolean {
    const d = domain.toLowerCase().replace(/\.$/, "");
    const own = [...appUrlList(), process.env.BETTER_AUTH_URL]
        .map((u) => { try { return u ? new URL(u).hostname.toLowerCase() : ""; } catch { return ""; } })
        .filter(Boolean);
    return own.includes(d) || RESERVED_ZONES.some((z) => d === z || d.endsWith("." + z));
}

const orgBrandRoutes = async (fastify) => {
    // GET /api/v1/brand — public
    // GET /api/v1/brand — public
    // Resolves org by:
    //   1. Host header (custom domain)
    //   2. Session (if logged in, even though this is a public route)
    //   3. Hardcoded fallback (marketing page visitor, no session)
    fastify.get("/api/v1/brand", async (request, reply) => {
        // Prefer X-Original-Host (set by the sitev2 server-to-server fetch, since
        // Node's fetch API strips the Host header and always uses the destination
        // hostname). Fall back to x-forwarded-host / host for direct browser calls.
        const host = (request.headers["x-original-host"] ??
            request.headers["x-forwarded-host"] ??
            request.headers.host ??
            "")
            .toString()
            .toLowerCase()
            .split(":")[0];
        if (host) {
            const byHost = await queryOne(`SELECT * FROM organizations
         WHERE custom_domain = ? AND domain_ssl_status = 'active'
         LIMIT 1`, [host]);
            if (byHost) {
                reply.header("x-brand-resolution", "host");
                return reply.send({ success: true, data: mapOrgToBrand(byHost) });
            }
        }
        // Try to resolve the user from the session — even on a public route,
        // a logged-in user should see their own org's brand, not the fallback.
        // We do this manually so the endpoint stays public (for marketing/landing).
        try {
            const { fromNodeHeaders } = await import("better-auth/node");
            const { auth } = await import("../../auth/better-auth.js");
            const session = await auth.api.getSession({
                headers: fromNodeHeaders(request.headers),
            });
            if (session?.user?.id) {
                const org = await brandOrgForUser(session.user.id);
                if (org) {
                    reply.header("x-brand-resolution", "session");
                    return reply.send({ success: true, data: mapOrgToBrand(org) });
                }
            }
        }
        catch {
            // No session or session lookup failed — fall through to HARDCODED_FALLBACK
        }
        reply.header("x-brand-resolution", "fallback");
        return reply.send({ success: true, data: HARDCODED_FALLBACK });
    });
    // GET /api/v1/brand/settings — authenticated org owner/admin. The public GET above must never carry
    // mail settings, so the Settings page used to open with an empty Email Sender / SMTP form and its Save
    // wrote those blanks over the stored values. The password itself is never returned, only whether one is set.
    fastify.get("/api/v1/brand/settings", {
        preHandler: [fastify.authenticate],
    }, async (request, reply) => {
        const userId = request.auth.userId;
        const requested = request.query?.organization_id;
        const orgId = requested || (await resolveActiveOrgId(userId));
        if (!orgId) {
            return reply.code(400).send({ success: false, error: { code: "bad_request", message: "organization_id required (or user has no org)" } });
        }
        if (!(await canEditBrand(orgId, userId))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Only org owner/admin can view mail settings" } });
        }
        const org = await queryOne(`SELECT * FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
        if (!org) {
            return reply.code(404).send({ success: false, error: { code: "not_found", message: "Organization not found" } });
        }
        return reply.send({
            success: true,
            data: {
                from_email: org.from_email ?? null,
                from_name: org.from_name ?? null,
                smtp_host: org.smtp_host ?? null,
                smtp_port: org.smtp_port != null ? String(org.smtp_port) : null,
                smtp_secure: org.smtp_secure ? "true" : "false",
                smtp_user: org.smtp_user ?? null,
                smtp_pass_set: !!org.smtp_pass,
            },
        });
    });
    // PUT /api/v1/brand — authenticated, requires a fresh seat subscription
    // (you can't edit brand without being a paying customer), then gated on
    // canEditBrand (org owner/admin) and canUseWhitelabel (the whitelabel
    // add-on must be active for the whitelabel-only fields).
    fastify.put("/api/v1/brand", {
        preHandler: [
            fastify.authenticate,
        ],
    }, async (request, reply) => {
        const userId = request.auth.userId;
        let body;
        try {
            body = updateBrandSchema.parse(request.body);
        }
        catch {
            return reply.code(400).send({
                success: false,
                error: { code: "validation_error", message: "Invalid request body" },
            });
        }
        let orgId = body.organization_id;
        if (!orgId) {
            orgId = (await resolveActiveOrgId(userId)) ?? undefined;
        }
        if (!orgId) {
            return reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "organization_id required (or user has no org)" },
            });
        }
        if (!(await canEditBrand(orgId, userId))) {
            return reply.code(403).send({
                success: false,
                error: { code: "forbidden", message: "Only org owner/admin can edit branding" },
            });
        }
        // Whitelabel-only fields require organizations.plan = 'whitelabel' AND
        // a fresh verification (see canUseWhitelabel 24h TTL). Reject any
        // whitelabel-only field on a free or stale org with a 403 + upgradable
        // code so the UI can show an "Add whitelabel" or "Refresh" CTA.
        const attemptedWhitelabelFields = WHITELABEL_ONLY_FIELDS.filter((f) => body[f] !== undefined);
        if (attemptedWhitelabelFields.length > 0 && !(await canUseWhitelabel(orgId, userId))) {
            return reply.code(403).send({
                success: false,
                error: {
                    code: "upgradable",
                    message: `Add the whitelabel add-on to use: ${attemptedWhitelabelFields.join(", ")}`,
                    fields: attemptedWhitelabelFields,
                },
            });
        }
        const setClauses = [];
        const values = [];
        const add = (col, val) => {
            setClauses.push(`${col} = ?`);
            values.push(val);
        };
        if (body.app_name !== undefined)
            add("app_name", body.app_name);
        if (body.logo_id !== undefined)
            add("logo_id", body.logo_id);
        if (body.favicon_id !== undefined)
            add("favicon_id", body.favicon_id);
        if (body.primary_color !== undefined)
            add("primary_color", body.primary_color);
        if (body.accent_color !== undefined)
            add("accent_color", body.accent_color);
        if (body.auth_logo_id !== undefined)
            add("auth_logo_id", body.auth_logo_id);
        if (body.auth_abstract_id !== undefined)
            add("auth_abstract_id", body.auth_abstract_id);
        if (body.terms_url !== undefined)
            add("terms_url", body.terms_url ?? null);
        if (body.privacy_url !== undefined)
            add("privacy_url", body.privacy_url ?? null);
        if (body.from_email !== undefined)
            add("from_email", body.from_email);
        if (body.from_name !== undefined)
            add("from_name", body.from_name);
        if (body.smtp_host !== undefined)
            add("smtp_host", body.smtp_host);
        if (body.smtp_port !== undefined) {
            add("smtp_port", body.smtp_port ? Number(body.smtp_port) : null);
        }
        if (body.smtp_secure !== undefined) {
            add("smtp_secure", typeof body.smtp_secure === "boolean" ? (body.smtp_secure ? 1 : 0)
                : (body.smtp_secure === "true" || body.smtp_secure === "1") ? 1 : 0);
        }
        if (body.smtp_user !== undefined)
            add("smtp_user", body.smtp_user);
        if (body.smtp_pass !== undefined)
            add("smtp_pass", body.smtp_pass);
        // Custom domain handling — generate verification token if domain changes
        if (body.custom_domain !== undefined) {
            const newDomain = body.custom_domain;
            const current = await queryOne(`SELECT custom_domain FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
            if (newDomain === null || newDomain === "") {
                // Clearing the custom domain
                add("custom_domain", null);
                add("custom_domain_verification_token", null);
                add("domain_verified_at", null);
                add("domain_ssl_status", "none");
            }
            else if (newDomain !== current?.custom_domain) {
                // The platform's own hosts can never be an org's custom domain (the brand for a host is looked up
                // by this column, so claiming the app's own host would rebrand the main login page), and a domain
                // can belong to one organization only.
                const normalizedDomain = String(newDomain).trim().toLowerCase();
                if (isReservedDomain(normalizedDomain)) {
                    return reply.code(400).send({
                        success: false,
                        error: { code: "reserved_domain", message: "That domain belongs to the platform and cannot be used as a custom domain" },
                    });
                }
                const taken = await queryOne(`SELECT id FROM organizations WHERE custom_domain = ? AND id <> ? LIMIT 1`, [normalizedDomain, orgId]);
                if (taken) {
                    return reply.code(409).send({
                        success: false,
                        error: { code: "domain_in_use", message: "That domain is already in use by another organization" },
                    });
                }
                // Setting a new domain — generate token, reset status
                const token = `gp-verify-${crypto.randomBytes(16).toString("hex")}`;
                add("custom_domain", newDomain);
                add("custom_domain_verification_token", token);
                add("domain_verified_at", null);
                add("domain_ssl_status", "pending");
            }
        }
        if (setClauses.length === 0) {
            return reply.code(400).send({ success: false, error: { code: "no_fields", message: "No fields to update" } });
        }
        // Capture the BEFORE state for the audit log (whitelabel-only fields only)
        const whitelabelFieldNames = WHITELABEL_ONLY_FIELDS;
        const touchedWhitelabelFields = whitelabelFieldNames.filter((f) => body[f] !== undefined);
        const before = touchedWhitelabelFields.length > 0
            ? await queryOne(`SELECT * FROM organizations WHERE id = ? LIMIT 1`, [orgId])
            : null;
        values.push(orgId);
        await execute(`UPDATE organizations SET ${setClauses.join(", ")} WHERE id = ?`, values);
        const updated = await queryOne(`SELECT * FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
        // Audit log entry — captures who, what, before/after, IP, user-agent
        if (touchedWhitelabelFields.length > 0) {
            const beforeValues = {};
            const afterValues = {};
            for (const f of touchedWhitelabelFields) {
                if (before)
                    beforeValues[f] = before[f];
                if (updated)
                    afterValues[f] = updated[f];
            }
            await execute(`INSERT INTO brand_audit_log
             (id, user_id, organization_id, action, fields, before_values, after_values, source, ip_address, user_agent)
           VALUES (?, ?, ?, 'brand_update', ?, ?, ?, 'api', ?, ?)`, [
                randomUUID(),
                userId,
                orgId,
                JSON.stringify(touchedWhitelabelFields),
                JSON.stringify(beforeValues),
                JSON.stringify(afterValues),
                requestIp(request),
                String(request.headers["user-agent"] ?? "").slice(0, 500),
            ]);
        }
        return reply.send({ success: true, data: mapOrgToBrand(updated ?? {}) });
    });
    // POST /api/v1/brand/verify-domain — DNS check + Caddy cert request
    // Plutomis Community: custom domains are part of white-label, which is not included.
};
export default orgBrandRoutes;
