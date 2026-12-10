/**
 * CSV reading and column mapping for the list import wizard. Moved out of the import tab so it can be tested; behaviour is the same
 * as before (delimiter detection, quoted fields, header matching), plus the helpers the dry run needs: canonical rows for the
 * server, the rows a dry run rejected as a CSV to download, and the reasons in plain words.
 */

export type FieldKey = "profile_url" | "name" | "first_name" | "last_name" | "headline" | "company" | "email" | "location";
export type ColumnMapping = Partial<Record<FieldKey, string>>;

export const COLUMN_LABELS: Record<FieldKey, string> = {
  profile_url: "LinkedIn Profile URL",
  name: "Full Name",
  first_name: "First Name",
  last_name: "Last Name",
  headline: "Headline / Title",
  company: "Company",
  email: "Email",
  location: "Location",
};

export const COLUMN_PATTERNS: Record<FieldKey, string[]> = {
  profile_url: ["profile_url", "linkedin_url", "url", "linkedin", "profile link", "linkedin profile"],
  name: ["name", "full_name", "fullname"],
  first_name: ["first_name", "firstname", "first"],
  last_name: ["last_name", "lastname", "last", "surname"],
  headline: ["headline", "title", "job_title", "position"],
  company: ["company", "current_company", "organization"],
  email: ["email", "email_address", "e-mail"],
  location: ["location", "city", "region"],
};

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const IMPORT_CHUNK_ROWS = 500;
export const SKIP_COLUMN = "SKIP_COLUMN";

/** Pick the delimiter (comma, tab or semicolon) that the header line uses most, ignoring quoted text. */
export function detectDelimiter(text: string): string {
  let inQuotes = false;
  const counts: Record<string, number> = { ",": 0, "\t": 0, ";": 0 };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    else if (!inQuotes && ch in counts) counts[ch]!++;
  }
  return counts["\t"]! > counts[","]! && counts["\t"]! >= counts[";"]! ? "\t" : counts[";"]! > counts[","]! ? ";" : ",";
}

/** Parse CSV text into rows of cells. Handles quoted fields, escaped quotes and quoted newlines. */
export function parseCsv(text: string, maxRows = Infinity): string[][] {
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\n" || (ch === "\r" && next === "\n")) && !inQuotes) {
      if (ch === "\r") i++;
      row.push(cell);
      cell = "";
      rows.push(row.map((c) => c.trim()));
      row = [];
      if (rows.length > maxRows) return rows;
    } else {
      cell += ch;
    }
  }
  if (cell || row.length > 0) {
    row.push(cell);
    rows.push(row.map((c) => c.trim()));
  }
  return rows;
}

export function detectColumnMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const normalized = headers.map((h) => h.toLowerCase().trim());
  const taken = new Set<number>();
  const fields = Object.keys(COLUMN_PATTERNS) as FieldKey[];
  const flat = normalized.map((h) => h.replace(/[\s-]+/g, "_"));
  const find = (field: FieldKey, loose: boolean) => {
    const patterns = COLUMN_PATTERNS[field];
    for (let i = 0; i < headers.length; i++) {
      if (taken.has(i)) continue;
      const exact = patterns.includes(flat[i]!) || patterns.includes(normalized[i]!);
      const looseHit = loose && patterns.some((p) => flat[i]!.includes(p)) && !(field === "name" && /first|last|company|organi[sz]ation|account/.test(flat[i]!));
      if (exact || looseHit) {
        mapping[field] = headers[i];
        taken.add(i);
        return;
      }
    }
  };
  fields.forEach((field) => find(field, false));
  fields.forEach((field) => {
    if (!mapping[field]) find(field, true);
  });
  return mapping;
}

/** What is still missing before the file can be checked: the profile URL column and a name column (or first name). */
export function mappingProblem(mapping: ColumnMapping, headers: string[]): string | null {
  if (!mapping.profile_url) return `We could not find the LinkedIn profile URL column. Columns in your file: ${headers.filter(Boolean).join(", ")}.`;
  if (!mapping.name && !mapping.first_name) return `We could not find a name column. Columns in your file: ${headers.filter(Boolean).join(", ")}.`;
  return null;
}

/** The data rows (blank lines dropped) keyed by the canonical column names the server reads, using the mapping the person chose. */
export function toCanonicalRows(all: string[][], mapping: ColumnMapping): Array<Record<string, string>> {
  const headers = all[0] ?? [];
  const dataRows = all.slice(1).filter((r) => r.some((c) => c));
  const indexOf: Partial<Record<FieldKey, number>> = {};
  (Object.keys(COLUMN_LABELS) as FieldKey[]).forEach((field) => {
    const header = mapping[field];
    if (header) {
      const idx = headers.indexOf(header);
      if (idx >= 0) indexOf[field] = idx;
    }
  });
  // The server prefers a full-name column over first and last, so when both parts are mapped only those are sent.
  if (indexOf.first_name !== undefined && indexOf.last_name !== undefined) delete indexOf.name;
  return dataRows.map((cells) => {
    const rec: Record<string, string> = {};
    (Object.keys(indexOf) as FieldKey[]).forEach((field) => {
      rec[field] = cells[indexOf[field] as number] ?? "";
    });
    return rec;
  });
}

/** The data rows of the file as they were (every original column), in the same order as toCanonicalRows. */
export function originalDataRows(all: string[][]): string[][] {
  return all.slice(1).filter((r) => r.some((c) => c));
}

const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export const REJECT_TEXT: Record<string, string> = {
  missing_url: "No profile URL",
  not_linkedin_profile: "Not a LinkedIn profile URL",
  missing_name: "No name",
  duplicate_in_file: "Appears earlier in this file",
  duplicate_in_list: "Already in this list",
  in_other_lists: "Already in another list (left out by choice)",
};

/** The rejected rows with a "Why" column in front, as CSV text the person can fix and upload again. */
export function rejectedRowsCsv(headers: string[], original: string[][], rejected: { index: number; reason: string }[]): string {
  const lines = [["Why", ...headers].map(quote).join(",")];
  for (const r of rejected) {
    const cells = original[r.index];
    if (!cells) continue;
    lines.push([REJECT_TEXT[r.reason] ?? r.reason, ...headers.map((_, i) => cells[i] ?? "")].map(quote).join(","));
  }
  return lines.join("\n");
}

/** Splits rows into the chunks the import route takes. */
export function chunk<T>(items: T[], size = IMPORT_CHUNK_ROWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
