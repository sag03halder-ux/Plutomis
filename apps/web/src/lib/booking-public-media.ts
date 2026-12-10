/**
 * Pictures and links of a public booking page: where an image is loaded from, the initials avatar used when there is no photo,
 * and the one place that decides whether a host's link may be shown at all (https only, never markup).
 * Tested in __tests__/booking-public-media.test.ts.
 */
import type { CoverPreset, PageLink, PageLinkKind } from "@/lib/api/booking-api";

/**
 * The address an image is loaded from. The API returns relative paths with `?v=<n>`; those are prefixed with the API base.
 * blob: and data: urls (the settings preview of a file that was just picked) pass through untouched. Anything else that is
 * not an https or http address or a relative path is refused.
 */
export function resolveImageUrl(url: string | null | undefined, apiBase: string): string | null {
  if (!url) return null;
  const u = url.trim();
  if (!u) return null;
  if (/^(blob:|data:image\/(png|jpe?g|webp);)/i.test(u)) return u;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith("/") && !u.startsWith("//")) return `${apiBase.replace(/\/+$/, "")}${u}`;
  return null;
}

/** FNV-1a: a small stable hash, so the same name always gets the same avatar. */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** "Ana Silva" gives "AS", "Madonna" gives "M", an empty name gives "?". At most two letters, upper case. */
export function initialsOf(name: string): string {
  const words = name
    .normalize("NFKC")
    .split(/[\s\-_.]+/)
    .map((w) => Array.from(w).find((c) => /\p{L}|\p{N}/u.test(c)) ?? "")
    .filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? [words[0]] : [words[0], words[words.length - 1]];
  return letters.join("").toLocaleUpperCase();
}

export interface AvatarArt {
  /** CSS background: a gradient built only from the accent token */
  background: string;
}

/** A gradient from the page accent, varied by name (angle and where the light falls), so two hosts rarely look the same. */
export function avatarArt(name: string): AvatarArt {
  const h = hashString(name.trim().toLowerCase());
  const angle = [135, 160, 200, 225, 250, 110][h % 6];
  const lightX = 15 + ((h >>> 4) % 6) * 14;
  const lightY = 10 + ((h >>> 8) % 4) * 18;
  const depth = 0.55 + ((h >>> 12) % 4) * 0.08;
  return {
    background: `radial-gradient(circle at ${lightX}% ${lightY}%, hsl(var(--primary-foreground) / 0.28), transparent 55%), linear-gradient(${angle}deg, hsl(var(--primary)), hsl(var(--primary) / ${depth.toFixed(2)}))`,
  };
}

export const DEFAULT_COVER: CoverPreset = "waves";

export const COVER_PRESET_LIST: CoverPreset[] = ["waves", "grid", "dots", "blobs", "rays", "plain"];

export function coverPresetOf(p: string | null | undefined): CoverPreset {
  return (COVER_PRESET_LIST as string[]).includes(p ?? "") ? (p as CoverPreset) : DEFAULT_COVER;
}

// ---------------------------------------------------------------------------------------------------------------------
// links

export interface SafeLink {
  kind: PageLinkKind;
  href: string;
  label: string;
}

const KIND_LABEL: Record<PageLinkKind, string> = { linkedin: "LinkedIn", website: "Website", x: "X", youtube: "YouTube", other: "Link" };

/** The host name of an https link without "www.", used as the label of a website or other link. */
function hostOf(u: URL): string {
  return u.hostname.replace(/^www\./, "");
}

/**
 * The links of the host that are safe to show: https only (no javascript:, data:, http:), parsed as a real URL, no credentials in the
 * address, at most four. A link that fails any check is dropped, never repaired. The label is made from the kind and the host name,
 * never taken from the host as markup.
 */
export function safeLinks(links: PageLink[] | null | undefined): SafeLink[] {
  const out: SafeLink[] = [];
  for (const l of links ?? []) {
    if (out.length >= 4) break;
    if (!l || typeof l.url !== "string") continue;
    let u: URL;
    try {
      u = new URL(l.url.trim());
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) continue;
    const kind: PageLinkKind = (Object.keys(KIND_LABEL) as string[]).includes(l.kind) ? l.kind : "other";
    out.push({ kind, href: u.toString(), label: kind === "website" || kind === "other" ? hostOf(u) : KIND_LABEL[kind] });
  }
  return out;
}

/** Every anchor that leads away from the page carries these. */
export const EXTERNAL_REL = "noopener noreferrer nofollow";

// ---------------------------------------------------------------------------------------------------------------------
// zone names

/**
 * A short, readable name for a zone at an instant: "CET", "EST", "IST". Where the browser only knows an offset ("GMT+5:30" in one
 * locale, nothing better in the other) it is written "UTC+5:30", so a zone is never a bare "GMT-5".
 */
export function zoneShort(ms: number, tz: string): string {
  const name = (locale: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")?.value ?? "";
    } catch {
      return "";
    }
  };
  for (const loc of ["en-GB", "en-US", "en-IN"]) {
    const n = name(loc);
    if (n && !/^(GMT|UTC)[+-]/.test(n)) return n;
  }
  const n = name("en-GB");
  return n.replace(/^GMT(?=[+-])/, "UTC") || tz;
}
