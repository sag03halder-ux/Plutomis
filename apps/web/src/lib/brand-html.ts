/**
 * Pure function — no I/O, no side effects.
 * Rewrites the index.html shell with the org's brand:
 *   - <title>Loading…</title> → <title>{app_name}</title>
 *   - <link rel="icon" href="…">  → favicon_id URL (or unchanged if no favicon)
 *   - <style>:root{ --brand-primary:#xxx; --brand-accent:#xxx }</style> injected
 */

import { publicPageMeta } from "./public-page-meta.js";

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

/** The primary colour every organisation without its own colours has (the server's default brand). */
const DEFAULT_PRIMARY_COLOR = "#6366f1";

/**
 * A brand an organisation made its own (white label): its own domain, favicon, logo or colours. The platform's mark,
 * app icons and share image must not appear on its pages. Keep in step with logoKind() in brand-logo.ts (a test does).
 */
export function isCustomBrand(brand: Pick<BrandConfig, "logo_id" | "favicon_id" | "custom_domain" | "primary_color">): boolean {
  return (
    !!brand.logo_id ||
    !!brand.favicon_id ||
    !!brand.custom_domain ||
    (!!brand.primary_color && brand.primary_color.toLowerCase() !== DEFAULT_PRIMARY_COLOR)
  );
}

/**
 * For the platform's own public pages (lib/public-page-meta.ts: the partner programme), replaces the title the brand put in with the
 * page's own and adds its description and share title, so a link preview or a directory shows "Plutomis partner programme", never an
 * organisation's name or "Welcome to". Every other page is returned unchanged.
 */
export function injectPageMeta(html: string, urlPath: string): string {
  const meta = publicPageMeta(urlPath);
  if (!meta) return html;
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const tags = [
    `<meta name="description" content="${description}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta name="twitter:title" content="${title}">`,
  ].join("\n");
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`)
    .replace(/<meta\s+name=["']description["'][^>]*>\s*/gi, "")
    .replace(/<meta\s+property=["']og:(title|description)["'][^>]*>\s*/gi, "")
    .replace(/<meta\s+name=["']twitter:title["'][^>]*>\s*/gi, "")
    .replace("</head>", `${tags}\n</head>`);
}

export function injectBrandIntoHtml(html: string, brand: BrandConfig): string {
  let out = html;

  if (brand.app_name) {
    out = out.replace(
      /<title>Loading…<\/title>/i,
      `<title>${escapeHtml(brand.app_name)}</title>`
    );
  }

  if (brand.favicon_id) {
    const faviconHref = buildAssetUrl(brand.favicon_id);
    const linkTag = `<link rel="icon" href="${faviconHref}">`;
    if (out.match(/<link[^>]+rel=["](?:shortcut )?icon["][^>]*>/i)) {
      out = out.replace(
        /<link[^>]+rel=["](?:shortcut )?icon["][^>]*>/i,
        linkTag
      );
    } else {
      out = out.replace("</head>", `${linkTag}\n</head>`);
    }
  }

  // The loading splash is the neutral globe orb, so it needs no brand handling. The app icons carry the Plutomis mark by
  // default; a custom brand never shows it: the platform's home screen icon, manifest and share image go (its favicon, when
  // it has one, becomes the home screen icon).
  if (isCustomBrand(brand)) {
    // The home screen icon: the brand's favicon when it has one (replaced in place, so a second run changes nothing), else none.
    const touch = /<link rel="apple-touch-icon"[^>]*>/;
    if (brand.favicon_id) {
      const tag = `<link rel="apple-touch-icon" href="${buildAssetUrl(brand.favicon_id)}">`;
      out = touch.test(out) ? out.replace(touch, tag) : out.replace("</head>", `${tag}\n</head>`);
    } else {
      out = out.replace(/<link rel="apple-touch-icon"[^>]*>\s*/, "");
    }
    out = out.replace(/<link rel="manifest"[^>]*>\s*/, "");
    out = out.replace(/<meta property="og:image"[^>]*>\s*/, "");
    out = out.replace(/<meta property="og:site_name"[^>]*>\s*/, "");
    out = out.replace(/<meta name="theme-color"[^>]*>\s*/, "");
  }

  const cssVars: string[] = [];
  if (brand.primary_color) cssVars.push(`--brand-primary:${brand.primary_color}`);
  if (brand.accent_color)  cssVars.push(`--brand-accent:${brand.accent_color}`);
  if (cssVars.length > 0) {
    const styleBlock = `<style>:root{${cssVars.join(";")}}</style>`;
    if (out.includes(":root{")) {
      out = out.replace(
        /<style>:root\{[^}]*\}<\/style>/i,
        styleBlock
      );
    } else {
      out = out.replace("</head>", `${styleBlock}\n</head>`);
    }
  }

  return out;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildAssetUrl(fileId: string): string {
  return `/api/v1/storage/brand/files/${encodeURIComponent(fileId)}/view`;
}
