/** Labels and small pure helpers for the Memory page. */
import type { Memory, MemoryKind, MemoryScope } from "@/lib/api/agent-api";

export const KIND_LABEL: Record<MemoryKind, string> = { fact: "Fact", preference: "Preference", playbook: "Playbook", person_note: "Person note" };
export const KIND_HINT: Record<MemoryKind, string> = {
  fact: "Something true about your business, like hours or pricing.",
  preference: "How you like things done, like tone or length.",
  playbook: "A way of working Pluto should follow.",
  person_note: "What to remember about a person or company.",
};
export const SCOPE_LABEL: Record<MemoryScope, string> = { workspace: "Team", user: "Just me" };
export const SOURCE_LABEL: Record<Memory["source"], string> = { agent: "Suggested by Pluto", user: "Written by a person", import: "Imported" };

export type MemoryTab = "all" | "team" | "mine" | "archived";
export const TABS: { value: MemoryTab; label: string }[] = [
  { value: "all", label: "All" },
  { value: "team", label: "Team" },
  { value: "mine", label: "Mine" },
  { value: "archived", label: "Archived" },
];

/** The list request for a tab. "all" shows everything this person can see. */
export function requestFor(tab: MemoryTab, q: string, kind: MemoryKind | "any") {
  return {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(kind !== "any" ? { kind } : {}),
    ...(tab === "team" ? { scope: "workspace" as const } : tab === "mine" ? { scope: "user" as const } : {}),
    include_archived: tab === "archived",
    limit: 200,
  };
}

/** Archived memories only show on the Archived tab (the server returns active and archived together then). */
export function visibleOn(tab: MemoryTab, items: Memory[]): Memory[] {
  return tab === "archived" ? items.filter((m) => m.archived) : items.filter((m) => !m.archived);
}

export function whoCanSee(m: Pick<Memory, "scope" | "visibility">): string {
  if (m.scope === "workspace") return "Everyone on the team sees it and Pluto uses it for everyone";
  return m.visibility === "team" ? "Visible to the team; Pluto only uses it for you" : "Only you see it and Pluto only uses it for you";
}

export function lastUsed(m: Pick<Memory, "last_used_at" | "use_count">, now = Date.now()): string {
  if (!m.last_used_at) return "Not used yet";
  const days = Math.floor((now - new Date(m.last_used_at).getTime()) / 86_400_000);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return `Used ${m.use_count} ${m.use_count === 1 ? "time" : "times"}, last ${when}`;
}

export function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
