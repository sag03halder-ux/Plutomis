/**
 * Turn stored data (lead profile URLs, feed links, AI output, scraped pages)
 * into an href that cannot run script.
 *
 * React 18 does not block `javascript:` hrefs, so every link built from data
 * must go through one of these. Only absolute http(s) URLs pass. Anything
 * else (javascript:, data:, vbscript:, relative or protocol-relative URLs,
 * or values with control characters a browser would strip) returns null, and
 * the caller should then render no link.
 */

// Browsers drop tabs and newlines anywhere in a URL and trim C0 controls and
// spaces at the ends, so "java\tscript:" is still javascript:. Reject them.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

function parseHttpUrl(raw: unknown): { href: string; url: URL } | null {
  if (typeof raw !== "string") return null;
  const href = raw.trim();
  if (!href || CONTROL_CHARS.test(href)) return null;
  if (!/^https?:\/\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  return { href, url };
}

/** An absolute http(s) URL, or null. */
export function safeExternalUrl(raw: unknown): string | null {
  return parseHttpUrl(raw)?.href ?? null;
}

/**
 * Like safeExternalUrl, but a bare domain such as "acme.com" gets "https://"
 * in front (company and fund websites are often stored that way).
 */
export function safeWebsiteUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return safeExternalUrl(v);
  // Anything with its own scheme (javascript:, mailto:, data:) or starting
  // with "/" is not a bare domain.
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith("/")) return null;
  const withScheme = `https://${v}`;
  const parsed = parseHttpUrl(withScheme);
  return parsed && parsed.url.hostname.includes(".") ? parsed.href : null;
}

export function isLinkedInHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return h === "linkedin.com" || h.endsWith(".linkedin.com");
}

/** An http(s) URL on linkedin.com (or a subdomain of it), or null. A bare "linkedin.com/..." gets "https://". */
export function safeLinkedInUrl(raw: unknown): string | null {
  // Older CSV imports stored "www.linkedin.com/in/jane" without a scheme.
  const v = typeof raw === "string" ? raw.trim() : raw;
  const withScheme = typeof v === "string" && /^(?:[a-z0-9-]+\.)*linkedin\.com(?:[/?#]|$)/i.test(v) ? `https://${v}` : v;
  const parsed = parseHttpUrl(withScheme);
  if (!parsed || !isLinkedInHost(parsed.url.hostname)) return null;
  return parsed.href;
}
