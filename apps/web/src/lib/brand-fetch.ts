/**
 * Server-side brand resolver. Called by the Vite plugin (dev) and the
 * custom Node.js server (prod) to resolve brand for a given Host header.
 *
 * Caching: 2-minute TTL per host, but ONLY for host-resolved brands (the
 * custom-domain / whitelabel path). Session-resolved brands (shared host
 * with logged-in user) and the hardcoded fallback are NEVER cached, so
 * different users on the same shared host always get their own org's brand.
 *
 * Brand changes propagate within 2 minutes for custom-domain customers;
 * shared-host users get the latest brand on every request (cheap: one
 * indexed query + a session lookup).
 */

interface BrandConfig {
  id: string;
  app_name: string | null;
  logo_id: string | null;
  favicon_id: string | null;
  primary_color: string;
  accent_color: string;
  auth_logo_id: string | null;
  auth_abstract_id: string | null;
  terms_url: string | null;
  privacy_url: string | null;
  custom_domain: string | null;
  domain_ssl_status: string;
  from_email: string | null;
  from_name: string | null;
  smtp_host: string | null;
  smtp_port: string | null;
  smtp_secure: string | null;
  smtp_user: string | null;
  smtp_pass: string | null;
}

export type { BrandConfig };

const HARDCODED_FALLBACK: BrandConfig = {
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
  from_email: null,
  from_name: null,
  smtp_host: null,
  smtp_port: null,
  smtp_secure: null,
  smtp_user: null,
  smtp_pass: null,
};

interface CacheEntry {
  brand: BrandConfig;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const TTL_MS = 2 * 60 * 1000;

export async function fetchBrandForHost(
  host: string,
  apiBase = process.env.API_BASE || "http://localhost:4000",
  cookieHeader?: string,
): Promise<BrandConfig> {
  const key = host.toLowerCase().split(":")[0];

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.brand;
  }

  try {
    // Node.js fetch strips the `Host` header on outgoing requests — it always
    // sends `Host: <destination>` regardless of what we pass in. To preserve
    // the original request host for brand resolution, send it as X-Original-Host
    // and have the api-server prefer that header over its own Host.
    const headers: Record<string, string> = { "X-Original-Host": key };
    if (cookieHeader) headers.Cookie = cookieHeader;
    const res = await fetch(`${apiBase}/api/v1/brand`, {
      headers,
      signal: AbortSignal.timeout(1000),
    });
    if (!res.ok) throw new Error(`brand api returned ${res.status}`);
    const body = await res.json();
    const brand: BrandConfig = body?.data
      ? { ...HARDCODED_FALLBACK, ...body.data }
      : HARDCODED_FALLBACK;

    // Only cache when the api-server resolved the brand by Host (custom domain).
    // Session-resolved and fallback responses vary per user and must not be cached.
    const resolution = res.headers.get("x-brand-resolution");
    if (resolution === "host") {
      cache.set(key, { brand, expiresAt: Date.now() + TTL_MS });
    }
    return brand;
  } catch {
    return HARDCODED_FALLBACK;
  }
}

export function clearBrandCache(): void {
  cache.clear();
}
