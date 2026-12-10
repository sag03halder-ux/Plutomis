/** Reading working hours for people: grouped lines ("Mon to Fri: 09:00 to 17:00") and the share of a day a window covers. */

const DAY_ORDER = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const DAY_SHORT: Record<string, string> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };

function parseJson(value: unknown): any {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The campaign's working hours as readable lines, grouped by identical hours. null when none are stored (the server then
 * runs the campaign around the clock), an empty list when no day is on.
 */
export function describeWorkingHours(raw: unknown): string[] | null {
  const hours = parseJson(raw);
  if (!hours || typeof hours !== "object") return null;
  const groups = new Map<string, string[]>();
  for (const day of DAY_ORDER) {
    const d = (hours as any)[day];
    if (!d || d.active !== true) continue;
    const key = `${d.from} to ${d.to}`;
    groups.set(key, [...(groups.get(key) ?? []), day]);
  }
  if (groups.size === 0) return [];
  return [...groups.entries()].map(([range, days]) => {
    // "Mon to Fri" is only right when the days are consecutive.
    const consecutive = days.every((d, i) => i === 0 || DAY_ORDER.indexOf(d as any) === DAY_ORDER.indexOf(days[i - 1] as any) + 1);
    const names = days.length > 2 && consecutive ? `${DAY_SHORT[days[0]]} to ${DAY_SHORT[days[days.length - 1]]}` : days.map((d) => DAY_SHORT[d]).join(", ");
    return `${names}: ${range}`;
  });
}

const minutes = (t: string) => {
  const [h, m] = String(t).split(":").map((n) => parseInt(n, 10));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

/** Where a window sits in the 24 hour day, as percentages. Null when the end is not after the start. */
export function windowSpan(from: string, to: string): { left: number; width: number } | null {
  const a = minutes(from);
  const b = minutes(to);
  if (b <= a) return null;
  return { left: (a / 1440) * 100, width: ((b - a) / 1440) * 100 };
}
