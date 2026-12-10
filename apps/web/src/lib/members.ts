import type { WorkspaceMember } from "@/lib/api/workspace-members-api";

export function memberInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]![0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1]![0] ?? "" : "";
  return (first + last).toUpperCase();
}

/** Case-insensitive name match; names that start with the query come first. */
export function filterMembers(members: WorkspaceMember[], query: string): WorkspaceMember[] {
  const q = query.trim().toLowerCase();
  if (!q) return members;
  const starts: WorkspaceMember[] = [];
  const contains: WorkspaceMember[] = [];
  for (const m of members) {
    const name = m.name.toLowerCase();
    if (name.startsWith(q)) starts.push(m);
    else if (name.includes(q)) contains.push(m);
  }
  return [...starts, ...contains];
}
