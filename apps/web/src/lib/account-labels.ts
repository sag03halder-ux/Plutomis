/** Words for the account facts shown on Settings > Profile. */

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super admin",
  admin: "Admin",
  employee: "Member",
  member: "Member",
  owner: "Owner",
};

/** "super_admin" reads "Super admin"; an unknown role is spelled out (underscores to spaces, first letter up), nothing reads "Member". */
export function roleLabel(role: string | null | undefined): string {
  const r = (role ?? "").trim().toLowerCase();
  if (!r) return "Member";
  if (ROLE_LABELS[r]) return ROLE_LABELS[r];
  const words = r.replace(/[_-]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "November 2026" for the member-since line; null when the date is missing or unreadable (the field is then left out, not shown as a dash). */
export function memberSince(createdAt: string | null | undefined): string | null {
  if (!createdAt) return null;
  const d = new Date(createdAt);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
