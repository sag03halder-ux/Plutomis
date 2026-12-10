/**
 * The form of the booking page and what it turns into: the link rules, the unsaved form as the public page's data (for the live preview),
 * and the pieces of the save request. Pure, so the preview and the save always agree on what a blank or an invalid value means.
 */

import type { BookingPage, CoverPreset, MeetingType, PageAccent, PageImageKind, PageLink, PageLinkKind } from "@/lib/api/booking-api";
import type { PublicMeetingType, PublicPage } from "@/lib/api/booking-public-api";

export const MAX_LINKS = 4;
export const HEADLINE_MAX = 160;
export const ABOUT_MAX = 2000;
export const LINK_URL_MAX = 300;

export const LINK_KINDS: { value: PageLinkKind; label: string; placeholder: string }[] = [
  { value: "linkedin", label: "LinkedIn", placeholder: "https://www.linkedin.com/in/your-name" },
  { value: "website", label: "Website", placeholder: "https://your-site.com" },
  { value: "x", label: "X", placeholder: "https://x.com/your-name" },
  { value: "youtube", label: "YouTube", placeholder: "https://www.youtube.com/@your-channel" },
  { value: "other", label: "Other", placeholder: "https://" },
];

export interface LinkRow {
  /** a stable key for the list, never sent */
  id: string;
  kind: PageLinkKind;
  url: string;
}

export interface ProfileForm {
  slug: string;
  title: string;
  intro: string;
  headline: string;
  about: string;
  cover_preset: CoverPreset | null;
  links: LinkRow[];
  accent: PageAccent;
  confirmation_message: string;
  meeting_type_ids: string[];
  is_enabled: boolean;
}

let rowCounter = 0;
export const newLinkRow = (kind: PageLinkKind = "website", url = ""): LinkRow => ({ id: `l${++rowCounter}`, kind, url });

/** null when the address is fine (or empty: an empty row is simply left out), else the words shown under the field. */
export function linkError(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (v.length > LINK_URL_MAX) return `Keep the address under ${LINK_URL_MAX} characters.`;
  if (/\s/.test(v)) return "An address cannot contain spaces.";
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return /^[a-z0-9.-]+\.[a-z]{2,}/i.test(v) ? "Start the address with https://" : "Enter a full web address, for example https://your-site.com";
  }
  if (u.protocol !== "https:") return "Only https:// addresses are allowed.";
  if (u.username || u.password) return "Leave out any user name or password.";
  if (!u.hostname.includes(".")) return "That does not look like a web address.";
  return null;
}

export const isValidLink = (raw: string): boolean => raw.trim() !== "" && linkError(raw) === null;

/** The rows that go to the server and to the preview: not empty, valid, at most four. */
export function cleanLinks(rows: LinkRow[]): PageLink[] {
  return rows.filter((r) => isValidLink(r.url)).slice(0, MAX_LINKS).map((r) => ({ kind: r.kind, url: new URL(r.url.trim()).toString() }));
}

export const hasLinkProblem = (rows: LinkRow[]): boolean => rows.length > MAX_LINKS || rows.some((r) => linkError(r.url) !== null);

export const linksToRows = (links: PageLink[] | undefined | null): LinkRow[] => (links ?? []).slice(0, MAX_LINKS).map((l) => newLinkRow(l.kind, l.url));

export const blankForm = (slug: string): ProfileForm => ({
  slug,
  title: "",
  intro: "",
  headline: "",
  about: "",
  cover_preset: null,
  links: [],
  accent: "primary",
  confirmation_message: "",
  meeting_type_ids: [],
  is_enabled: false,
});

export function formFromPage(page: BookingPage): ProfileForm {
  return {
    slug: page.slug,
    title: page.title ?? "",
    intro: page.intro ?? "",
    headline: page.headline ?? "",
    about: page.about ?? "",
    cover_preset: page.cover_preset ?? null,
    links: linksToRows(page.links),
    accent: page.accent,
    confirmation_message: page.confirmation_message ?? "",
    meeting_type_ids: page.meeting_type_ids,
    is_enabled: page.is_enabled,
  };
}

/** Compares two forms ignoring the throwaway row keys and blank link rows. */
export function sameForm(a: ProfileForm, b: ProfileForm): boolean {
  const norm = (f: ProfileForm) => JSON.stringify({ ...f, links: f.links.filter((l) => l.url.trim() !== "").map((l) => ({ kind: l.kind, url: l.url.trim() })) });
  return norm(a) === norm(b);
}

const nz = (s: string): string | null => (s.trim() ? s.trim() : null);

/** The body of `PUT /booking/page`. */
export function toSaveBody(f: ProfileForm, version?: number) {
  return {
    slug: f.slug.trim().toLowerCase(),
    title: nz(f.title),
    intro: nz(f.intro),
    headline: nz(f.headline),
    about: nz(f.about),
    cover_preset: f.cover_preset,
    links: cleanLinks(f.links),
    accent: f.accent,
    confirmation_message: nz(f.confirmation_message),
    meeting_type_ids: f.meeting_type_ids,
    is_enabled: f.is_enabled,
    ...(version !== undefined ? { version } : {}),
  };
}

/** The picture of each kind that the preview shows: a blob: url of a new one, the saved url, or null (none, or about to be removed). */
export type PreviewImages = Record<PageImageKind, string | null>;

/** The unsaved form as the public page's data, so the preview shows what a visitor would see after Save. */
export function toPreviewPage(f: ProfileForm, images: PreviewImages, hostName: string): PublicPage["page"] {
  return {
    title: nz(f.title),
    intro: nz(f.intro),
    accent: f.accent,
    host_name: hostName.trim() || "Your name",
    headline: nz(f.headline),
    about: nz(f.about),
    cover_preset: f.cover_preset,
    photo_url: images.photo,
    cover_url: images.cover,
    logo_url: images.logo,
    links: cleanLinks(f.links),
  };
}

/** The ticked meeting types as the public page lists them. Where the full type is not known (still loading) the plain fields stand in. */
export function toPreviewMeetingTypes(
  chosen: { id: string; name: string; duration_min: number; link_only: boolean }[],
  full: Pick<MeetingType, "id" | "description" | "location_kind" | "questions" | "link_only_url">[] | undefined,
): PublicMeetingType[] {
  return chosen.map((t) => {
    const m = full?.find((x) => x.id === t.id);
    return {
      key: t.id,
      name: t.name,
      description: m?.description ?? null,
      duration_min: t.duration_min,
      location_kind: m?.location_kind ?? (t.link_only ? "external_link" : "meet"),
      questions: m?.questions ?? [],
      link_only_url: m?.link_only_url ?? null,
    };
  });
}

/** The address of a saved picture for use in an <img>: relative API paths get the API base, blob: and data: urls pass through. */
export function imageSrc(url: string | null | undefined, apiBase: string): string | null {
  if (!url) return null;
  if (/^(blob:|data:|https?:\/\/)/i.test(url)) return url;
  return `${apiBase}${url}`;
}
