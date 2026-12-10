/**
 * What the campaign page's "Save changes" actually persists: the fields only the page-level save writes (name, sender accounts,
 * lead sheet, schedule). The Campaign Flow tab and the Bot tab save themselves, so their edits are not "unsaved changes" here.
 * `snapshot` is taken when the campaign loads and after every save; `changedFields` names what differs from it.
 */
export interface DirtyInput {
  name?: string | null;
  accountIds: string[];
  leadSheetId?: string | null;
  scheduleTimezone?: string | null;
  workingHours?: unknown;
}

export interface DirtySnapshot {
  name: string;
  accounts: string;
  sheet: string;
  timezone: string;
  hours: string;
}

const stable = (v: unknown): string => {
  let value = v;
  for (let i = 0; i < 2 && typeof value === "string"; i++) {
    try {
      value = JSON.parse(value as string);
    } catch {
      break;
    }
  }
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") return String(value);
  const sort = (x: any): any => (Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x);
  return JSON.stringify(sort(value));
};

export function snapshot(i: DirtyInput): DirtySnapshot {
  return {
    name: (i.name ?? "").trim(),
    accounts: [...i.accountIds].sort().join(","),
    sheet: i.leadSheetId ?? "",
    timezone: i.scheduleTimezone ?? "",
    hours: stable(i.workingHours),
  };
}

const LABELS: Record<keyof DirtySnapshot, string> = { name: "name", accounts: "sender accounts", sheet: "lead sheet", timezone: "time zone", hours: "working hours" };

export function changedFields(base: DirtySnapshot | null, now: DirtySnapshot): string[] {
  if (!base) return [];
  return (Object.keys(LABELS) as Array<keyof DirtySnapshot>).filter((k) => base[k] !== now[k]).map((k) => LABELS[k]);
}
