/**
 * CSV of the people picked in the table, from the rows the table already holds (no extra request). The outreach export of the
 * Outreach view stays server side; this one is for a hand picked selection in All people.
 */
import type { PersonRow } from "@/lib/api/crm-api";

export const PEOPLE_CSV_COLUMNS = ["Name", "Headline", "Company", "Email", "Location", "Owner", "Tags", "Last activity", "Added"] as const;

/** One CSV cell. A value that starts with = + - or @ gets a leading quote so a spreadsheet reads it as text, not as a formula. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function peopleToCsv(rows: PersonRow[], ownerName: (id: string | null) => string): string {
  const lines = [PEOPLE_CSV_COLUMNS.map(csvCell).join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.full_name,
        r.headline,
        r.company?.name ?? r.company_name,
        r.primary_email,
        r.location,
        ownerName(r.owner_user_id),
        r.tags.map((t) => t.name).join("; "),
        r.last_interaction_at,
        r.created_at,
      ].map(csvCell).join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
