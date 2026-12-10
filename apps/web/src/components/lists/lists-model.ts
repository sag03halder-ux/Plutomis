/**
 * Pure helpers of the Lists page: the source labels (one neutral style, no per-type colour), the quality mix of a list, what needs
 * a look, what the delete dialog says, and the filters. Tested.
 */
import type { ListSummary } from "@/lib/api/leads-api";

export const SOURCE_LABELS: Record<string, string> = {
  linkedin_search: "LinkedIn search",
  sales_navigator: "Sales Navigator",
  linkedin_url_search: "LinkedIn URL search",
  post_engagers: "Post engagers",
  feed_automation: "Feed automation",
  custom_list: "CSV or custom list",
  icp_daily: "Daily ICP leads",
  vc_funds: "VC funds",
  career: "Career contacts",
  incoming_invitations: "Incoming invitations",
  sent_connection_requests: "Sent connection requests",
  existing_connections: "Existing connections",
  scheduled_post_campaigns: "Scheduled post campaigns",
};

/** Other spellings stored for the same source (agency-site wrote "url_search", older sheets "search"). */
const ALIASES: Record<string, string> = { url_search: "linkedin_url_search", search: "linkedin_search", csv: "custom_list", manual: "custom_list" };

export const normalizeSource = (raw: string | null | undefined) => {
  const k = raw || "custom_list";
  return ALIASES[k] ?? k;
};
export const sourceLabel = (raw: string | null | undefined) => SOURCE_LABELS[normalizeSource(raw)] ?? "Custom list";

export interface UiList {
  id: string;
  name: string;
  source: string;
  people: number;
  importStatus: string;
  importProgress: number;
  createdAt: string | null;
  updatedAt: string | null;
  accountId: string | null;
}

/** A lead sheet as the API returns it (snake_case with $id aliases), reduced to what the page uses. */
export function mapList(sheet: Record<string, any>): UiList {
  const progress = Math.min(100, Math.max(0, Math.round(Number(sheet.import_progress ?? 0) || 0)));
  return {
    id: String(sheet.id || sheet.$id),
    name: sheet.name || "Untitled list",
    source: normalizeSource(sheet.source_type || sheet.type),
    people: Number(sheet.lead_count ?? 0) || 0,
    importStatus: sheet.import_status || "idle",
    importProgress: progress,
    createdAt: sheet.created_at ?? null,
    updatedAt: sheet.updated_at ?? sheet.created_at ?? null,
    accountId: sheet.linkedin_account_id ?? null,
  };
}

export type Grade = "elite" | "hot" | "warm" | "cold" | "unscored";
export const GRADE_ORDER: Grade[] = ["elite", "hot", "warm", "cold", "unscored"];
export const GRADE_LABEL: Record<Grade, string> = { elite: "Elite", hot: "Hot", warm: "Warm", cold: "Cold", unscored: "Not scored" };

/** Segments of the quality bar as shares of the list; nothing for an empty list. The text alternative says every count. */
export function qualitySegments(grades: ListSummary["grades"] | undefined): { grade: Grade; count: number; pct: number }[] {
  if (!grades) return [];
  const total = GRADE_ORDER.reduce((n, g) => n + grades[g], 0);
  if (total === 0) return [];
  return GRADE_ORDER.filter((g) => grades[g] > 0).map((g) => ({ grade: g, count: grades[g], pct: (grades[g] / total) * 100 }));
}

export const qualityText = (grades: ListSummary["grades"] | undefined) => {
  const segs = qualitySegments(grades);
  return segs.length ? segs.map((s) => `${GRADE_LABEL[s.grade]} ${s.count.toLocaleString()}`).join(", ") : "No people";
};

/** The line under a list name that tells two lists with the same name apart. */
export const listSubline = (l: UiList, created: string) => `${sourceLabel(l.source)}${created ? `, created ${created}` : ""}`;

export type UsedFilter = "any" | "used" | "unused";
export function filterLists(lists: UiList[], summary: Map<string, ListSummary>, q: string, source: string, used: UsedFilter): UiList[] {
  const needle = q.trim().toLowerCase();
  return lists.filter((l) => {
    if (needle && !l.name.toLowerCase().includes(needle)) return false;
    if (source !== "all" && l.source !== source) return false;
    const n = summary.get(l.id)?.used_by.length ?? 0;
    if (used === "used" && n === 0) return false;
    if (used === "unused" && n > 0) return false;
    return true;
  });
}

/** What happens when a list is deleted, in the words of the dialog. `campaigns` are the ones that read from it. */
export function deleteWarning(l: Pick<UiList, "name" | "people">, campaigns: { name: string; status: string }[]) {
  const people = `${l.people.toLocaleString()} ${l.people === 1 ? "person" : "people"}`;
  const active = campaigns.filter((c) => c.status === "active");
  const lines = [`The list and its ${people} are deleted. This cannot be undone.`];
  if (campaigns.length > 0) {
    const who = campaigns.length === 1 ? "1 campaign uses" : `${campaigns.length} campaigns use`;
    const names = campaigns.slice(0, 3).map((c) => c.name).join(", ") + (campaigns.length > 3 ? ", and more" : "");
    const stops = active.length > 0 ? " Running campaigns stop getting new people." : "";
    lines.push(`${who} this list (${names}).${stops} If a campaign blocks the delete, the list is removed but its people stay where they are.`);
  }
  return {
    title: `Delete "${l.name}"?`,
    lines,
    /** a large list asks for its name before it goes */
    mustType: l.people > 100,
  };
}

export const needsAttention = (l: UiList, s: ListSummary | undefined): string[] => {
  const out = [...(s?.health ?? [])];
  if (l.importStatus === "failed" && !out.includes("Import failed")) out.unshift("Import failed");
  return out;
};
