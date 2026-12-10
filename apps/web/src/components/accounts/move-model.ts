/** What the Move dialog says, built from the server's counts. Pure, so the wording is tested without a screen. */

export type MoveCounts = {
  campaigns: number;
  leads: number;
  leadSheets: number;
  feedAutomationSettings: number;
  scheduledPosts: number;
  generatedPosts?: number;
  feedActivity?: number;
  otherRecords?: number;
};

export type MoveBlocker = { code: string; message: string; items?: Array<Record<string, unknown>> };

const n = (value: number) => value.toLocaleString("en-US");
const plural = (count: number, one: string, many: string) => `${n(count)} ${count === 1 ? one : many}`;

/** "2 campaigns, 5,208 leads, 12 lists", only what is not zero. Empty when nothing is attached to the account. */
export function movedParts(c: MoveCounts): string[] {
  const parts: Array<[number | undefined, string, string]> = [
    [c.campaigns, "campaign", "campaigns"],
    [c.leads, "lead", "leads"],
    [c.leadSheets, "list", "lists"],
    [c.feedAutomationSettings, "content automation setting", "content automation settings"],
    [c.scheduledPosts, "scheduled post", "scheduled posts"],
    [c.generatedPosts, "generated post", "generated posts"],
    [c.feedActivity, "automation activity entry", "automation activity entries"],
    [c.otherRecords, "related record (bot, replies and history)", "related records (bot, replies and history)"],
  ];
  return parts.filter(([count]) => (count ?? 0) > 0).map(([count, one, many]) => plural(count as number, one, many));
}

const STAYS_LABELS: Record<string, [string, string]> = {
  bookings: ["meeting", "meetings"],
  booking_links: ["booking link", "booking links"],
  slot_holds: ["held time slot", "held time slots"],
  meeting_recordings: ["meeting recording", "meeting recordings"],
  meeting_note_actions: ["meeting note action", "meeting note actions"],
  playbook_runs: ["playbook run", "playbook runs"],
  playbook_actions: ["playbook action", "playbook actions"],
  files: ["file", "files"],
  email_threads: ["email thread", "email threads"],
  email_events: ["email event", "email events"],
  email_replies: ["email reply", "email replies"],
};

/** Records that mention a moved lead and stay in the old workspace. */
export function staysParts(stays: Record<string, number> | undefined): string[] {
  return Object.entries(stays ?? {})
    .filter(([, count]) => count > 0)
    .map(([table, count]) => {
      const [one, many] = STAYS_LABELS[table] ?? [table.replace(/_/g, " "), table.replace(/_/g, " ")];
      return plural(count, one, many);
    });
}

/** The success line: the real counts from the response. */
export function movedSummary(c: MoveCounts | undefined): string {
  const parts = c ? movedParts(c) : [];
  return parts.length ? `Moved with it: ${parts.join(", ")}.` : "Nothing else was attached to it.";
}

/** The names a blocker lists (campaigns, lists, accounts, features), for display under its message. */
export function blockerItemLines(b: MoveBlocker): string[] {
  return (b.items ?? []).map((item) => {
    const name = (item.name ?? item.what ?? item.id ?? "Unnamed") as string;
    const others = Array.isArray(item.otherAccounts) ? (item.otherAccounts as Array<{ name?: string | null; id: string }>).map((o) => o.name || "another account") : [];
    if (others.length) return `${name}, also uses ${others.join(", ")}`;
    if (typeof item.count === "number") return `${name} (${n(item.count)})`;
    if (typeof item.leads === "number") return `${name} (${plural(item.leads, "lead", "leads")})`;
    return String(name);
  });
}
