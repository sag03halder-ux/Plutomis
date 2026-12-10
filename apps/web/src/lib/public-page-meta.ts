/**
 * Titles and descriptions of the platform's own public pages that are not an organisation's: the partner programme. They always say
 * Plutomis, whoever is signed in and whatever the host's brand is (the programme is Plutomis's, not a workspace's).
 *
 * The server (server/server.ts, injectPageMeta in lib/brand-html.ts) writes them into the first HTML, so a link preview, a directory or a
 * search engine reads them without running the app; the pages set the same text again in the browser (usePageMeta).
 */
export interface PublicPageMeta { title: string; description: string }

export const PARTNERS_META: PublicPageMeta = {
  title: "Plutomis partner programme: earn 30% for up to 12 months",
  description: "Earn 30% of every paid invoice, for up to 12 months, from each customer you refer to Plutomis. Apply to become a partner.",
};

export const PARTNER_TERMS_META: PublicPageMeta = {
  title: "Partner terms · Plutomis",
  description: "The terms of the Plutomis partner programme: commission, payouts, and what is not allowed.",
};

/** The meta for a request path (no leading slash needed, any case, a trailing slash allowed), or null for every other page. */
export function publicPageMeta(urlPath: string): PublicPageMeta | null {
  const p = `/${String(urlPath ?? "").split(/[?#]/)[0].replace(/^\/+/, "").replace(/\/+$/, "")}`.toLowerCase();
  if (p === "/partners") return PARTNERS_META;
  if (p === "/partners/terms") return PARTNER_TERMS_META;
  return null;
}
