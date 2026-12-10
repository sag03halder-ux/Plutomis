/*
  Pure helpers for the auth page: which form to open, whether this host is a white-label domain, and
  which legal links to show. No React, no network, so they are tested on their own.
*/

export type AuthMode = "sign-in" | "sign-up" | "forgot";

/** The starting form from `?mode=`. Anything unknown opens sign in. */
export function modeFromQuery(value: string | null | undefined): AuthMode {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "signup" || v === "sign-up" || v === "register" || v === "create") return "sign-up";
  if (v === "forgot" || v === "reset") return "forgot";
  return "sign-in";
}

/** The `?mode=` value for a form; sign in is the default and needs none. */
export function queryForMode(mode: AuthMode): string | null {
  if (mode === "sign-up") return "signup";
  if (mode === "forgot") return "forgot";
  return null;
}

/** The host the page is served from (one place, so a test can stand in for a customer's domain). */
export function currentHostname(): string {
  return typeof window === "undefined" ? "" : window.location.hostname;
}

/** Hosts that belong to the platform itself: the product, its review stacks, and a developer's machine. */
export function isPlatformHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "plutomis.com" || h.endsWith(".plutomis.com") || h === "plutomis.com" || h.endsWith(".plutomis.com");
}

interface BrandHostFields {
  custom_domain: string | null;
}

/** A white-label host: the brand came from a customer's own domain. These pages never mention the platform. */
export function isWhiteLabel(brand: BrandHostFields, hostname: string): boolean {
  return !!brand.custom_domain && !isPlatformHost(hostname);
}

/** A link a brand owner typed: only http(s) is ever put on the page. */
function safeUrl(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export const PLATFORM_TERMS_URL = "https://plutomis.com/terms-of-service";
export const PLATFORM_PRIVACY_URL = "https://plutomis.com/privacy-policy";
export const PLATFORM_SITE_URL = "https://plutomis.com";

interface LegalFields {
  terms_url: string | null;
  privacy_url: string | null;
}

/** The brand's own terms and privacy links; on the platform's hosts the platform's, on a white-label host nothing it did not set. */
export function legalLinks(brand: LegalFields, whiteLabel: boolean): { terms: string | null; privacy: string | null } {
  const terms = safeUrl(brand.terms_url) ?? (whiteLabel ? null : PLATFORM_TERMS_URL);
  const privacy = safeUrl(brand.privacy_url) ?? (whiteLabel ? null : PLATFORM_PRIVACY_URL);
  return { terms, privacy };
}

/** The logo for the sign-in page: the brand's sign-in logo, else its app logo. */
export function authLogoId(brand: { auth_logo_id: string | null; logo_id: string | null }): string | null {
  return brand.auth_logo_id || brand.logo_id || null;
}

/** The words that go with each form. The trial line is only said for the platform's own brand. */
export function copyFor(mode: AuthMode, whiteLabel: boolean): { title: string; lead: string; submit: string } {
  if (mode === "forgot") return { title: "Reset your password", lead: "Enter your email and we will send you a link to choose a new one.", submit: "Send reset link" };
  if (mode === "sign-up") {
    return whiteLabel
      ? { title: "Create your account", lead: "It takes a minute.", submit: "Create account" }
      : { title: "Start your free trial", lead: "New customers get a 5-day free trial.", submit: "Create account" };
  }
  return { title: "Welcome back", lead: "Sign in to your workspace.", submit: "Sign in" };
}
