import { Award, Briefcase, Building2, GraduationCap, Languages, MapPin, Users, type LucideIcon } from "lucide-react";

export type Keyword = { type: "include" | "exclude" | "remove"; text: string };
export type FilterItem = { id: string; name: string; urn: string };
export type FilterCategory =
  | "locations"
  | "industries"
  | "current_companies"
  | "past_companies"
  | "schools"
  | "skills"
  | "connections_of"
  | "followers_of"
  | "profile_languages";
export type Filters = Partial<Record<FilterCategory, FilterItem[]>>;

export type FilterCategoryDef = {
  id: FilterCategory;
  label: string;
  icon: LucideIcon;
  apiType: string;
  staticOptions?: FilterItem[];
};

/** The most keywords one search takes. */
export const MAX_KEYWORDS = 6;
/** The most people one auto import asks for. */
export const MAX_AUTO_IMPORT = 800;

export const filterCategories: FilterCategoryDef[] = [
  { id: "locations", label: "Locations", icon: MapPin, apiType: "LOCATION" },
  { id: "industries", label: "Industries", icon: Building2, apiType: "INDUSTRY" },
  { id: "current_companies", label: "Current companies", icon: Briefcase, apiType: "COMPANY" },
  { id: "past_companies", label: "Past companies", icon: Building2, apiType: "COMPANY" },
  { id: "connections_of", label: "Connection of", icon: Users, apiType: "PEOPLE" },
  { id: "followers_of", label: "Followers of", icon: Users, apiType: "PEOPLE" },
  { id: "schools", label: "Schools", icon: GraduationCap, apiType: "SCHOOL" },
  { id: "skills", label: "Skills", icon: Award, apiType: "SKILL" },
  {
    id: "profile_languages",
    label: "Profile Languages",
    icon: Languages,
    apiType: "LANGUAGE",
    staticOptions: [
      { id: "en", name: "English", urn: "urn:li:fs_language:en" },
      { id: "es", name: "Spanish", urn: "urn:li:fs_language:es" },
      { id: "fr", name: "French", urn: "urn:li:fs_language:fr" },
      { id: "de", name: "German", urn: "urn:li:fs_language:de" },
      { id: "it", name: "Italian", urn: "urn:li:fs_language:it" },
      { id: "pt", name: "Portuguese", urn: "urn:li:fs_language:pt" },
      { id: "zh", name: "Chinese", urn: "urn:li:fs_language:zh" },
      { id: "ja", name: "Japanese", urn: "urn:li:fs_language:ja" },
      { id: "ko", name: "Korean", urn: "urn:li:fs_language:ko" },
      { id: "ru", name: "Russian", urn: "urn:li:fs_language:ru" },
      { id: "ar", name: "Arabic", urn: "urn:li:fs_language:ar" },
      { id: "nl", name: "Dutch", urn: "urn:li:fs_language:nl" },
    ],
  },
];

/** Reads a JSON string (how a sheet stores keywords and filters) or an object, and falls back when it is neither. */
export function safeParseJSON<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  if (value && typeof value === "object") return value as T;
  return fallback;
}

/** Keywords of one kind, trimmed, empty ones dropped (what the search and the auto import send). */
export function keywordTexts(keywords: Keyword[], type: "include" | "exclude"): string[] {
  return keywords
    .filter((k) => k.type === type)
    .map((k) => k.text.trim())
    .filter((t) => t.length > 0);
}

/**
 * How many searches an auto import will fan out into: one per value of the largest axis that has two or more values (the
 * included keywords count as an axis). `null` when it is a single search, so the hint is not shown.
 */
export function searchFanOut(keywords: Keyword[], filters: Filters): number | null {
  const includeKw = keywords.filter((k) => k.type === "include" && k.text.trim()).map((k) => k.text.trim());
  const counts = filterCategories.map((c) => (filters[c.id] || []).length).filter((n) => n >= 2);
  if (includeKw.length >= 2) counts.unshift(includeKw.length);
  if (counts.length === 0) return null;
  counts.sort((a, b) => b - a);
  return counts[0];
}

/** One line per thing that is set, for the audience rail: "Keywords: 2", "Locations: 3". */
export function setFilterSummary(keywords: Keyword[], filters: Filters): Array<{ id: string; label: string; kind: "keywords" | FilterCategory }> {
  const out: Array<{ id: string; label: string; kind: "keywords" | FilterCategory }> = [];
  const kw = keywordTexts(keywords, "include").length + keywordTexts(keywords, "exclude").length;
  if (kw > 0) out.push({ id: "keywords", label: `Keywords: ${kw}`, kind: "keywords" });
  for (const c of filterCategories) {
    const n = (filters[c.id] || []).length;
    if (n > 0) out.push({ id: c.id, label: `${c.label}: ${n}`, kind: c.id });
  }
  return out;
}
