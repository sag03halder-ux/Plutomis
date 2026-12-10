/**
 * The setup checklist of a draft campaign. The three blocking items are exactly the rules Start already enforces
 * (a sender account, a follow-up message when the step is on, working hours that can send); the others are advice.
 * Pure: the page passes in what it knows.
 */
import { workingHoursProblem } from "@/lib/campaign-validation";
import { usesDeckLink } from "@/lib/template-variables";

export type SetupTab = "audience" | "targeting" | "campaign-flow" | "schedule";

export interface SetupInput {
  senderNames: string[];
  hasLeadSheet: boolean;
  leadSheetName?: string | null;
  leadCount: number;
  messageTemplate?: string | null;
  followUpProblem: string | null;
  workingHours: unknown;
  /** Some message of the campaign uses the pitch deck link variable. */
  usesDeckLink?: boolean;
  /** false: the workspace has no pitch deck. null or left out: not known. */
  hasDeck?: boolean | null;
}

export interface SetupItem {
  key: "sender" | "audience" | "note" | "follow_up" | "hours" | "deck";
  label: string;
  /** What is set, or what is missing, in one plain sentence. */
  detail: string;
  done: boolean;
  /** Blocks Start (the same rules the Start button enforced before). */
  blocking: boolean;
  /** The tab that fixes it, or null when the header's account menu does. */
  tab: SetupTab | null;
  action?: string;
  /** A page (not a tab of the campaign) that fixes it. */
  href?: string;
}

export function buildSetupChecklist(i: SetupInput): SetupItem[] {
  const hoursProblem = workingHoursProblem(i.workingHours);
  const hoursSet = !!i.workingHours && typeof i.workingHours !== "undefined";
  const hasNote = !!(i.messageTemplate && i.messageTemplate.trim());
  // Only when a message uses the pitch deck link and there is no deck: advice, never blocking (those messages are held, not sent, until a deck is uploaded)
  const deckItem: SetupItem[] = i.usesDeckLink && i.hasDeck === false
    ? [{ key: "deck", label: "Pitch deck", detail: "A message in this campaign uses the pitch deck link, but no deck is uploaded. Those messages are held, not sent, until you upload one.", done: false, blocking: false, tab: null, href: "/raise/profile", action: "Upload your deck" }]
    : [];
  return [
    i.senderNames.length > 0
      ? { key: "sender", label: "Sender", detail: i.senderNames.join(", "), done: true, blocking: false, tab: null }
      : { key: "sender", label: "Sender", detail: "Choose the LinkedIn account this campaign sends from, in the account menu above.", done: false, blocking: true, tab: null },
    i.hasLeadSheet && i.leadCount > 0
      ? { key: "audience", label: "Audience", detail: `${i.leadSheetName ? `${i.leadSheetName}, ` : ""}${i.leadCount.toLocaleString()} ${i.leadCount === 1 ? "lead" : "leads"}`, done: true, blocking: false, tab: "audience" }
      : { key: "audience", label: "Audience", detail: "No leads yet. Add leads so the campaign has someone to contact.", done: false, blocking: false, tab: i.hasLeadSheet ? "audience" : "targeting", action: "Add leads" },
    hasNote
      ? { key: "note", label: "Connection note", detail: "Written", done: true, blocking: false, tab: "campaign-flow" }
      : { key: "note", label: "Connection note", detail: "Optional. Without one the request is sent with no note.", done: false, blocking: false, tab: "campaign-flow", action: "Write it" },
    i.followUpProblem
      ? { key: "follow_up", label: "Follow-up message", detail: "The Follow-up step is on but no message is written, so nobody would be messaged after accepting.", done: false, blocking: true, tab: "campaign-flow", action: "Write it" }
      : { key: "follow_up", label: "Follow-up message", detail: "Written, or the step is off", done: true, blocking: false, tab: "campaign-flow" },
    hoursProblem
      ? { key: "hours", label: "Working hours", detail: hoursProblem, done: false, blocking: true, tab: "schedule", action: "Fix hours" }
      : hoursSet
        ? { key: "hours", label: "Working hours", detail: "Set", done: true, blocking: false, tab: "schedule" }
        : { key: "hours", label: "Working hours", detail: "Not set. The campaign would send at any time of day.", done: false, blocking: false, tab: "schedule", action: "Set hours" },
    ...deckItem,
  ];
}

export const setupProgress = (items: SetupItem[]) => ({ done: items.filter((x) => x.done).length, total: items.length });
export const startBlockers = (items: SetupItem[]) => items.filter((x) => x.blocking && !x.done);

const asList = (v: unknown): any[] => {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
};

/** True when any message of the campaign (connection note, LinkedIn and email follow-ups, InMail) uses the pitch deck link variable. */
export function campaignUsesDeckLink(c: Record<string, any> | null | undefined): boolean {
  if (!c) return false;
  const texts: unknown[] = [c.message_template, c.inmail_message, c.inmail_subject];
  for (const list of [c.followUpMessages, c.follow_up_messages, c.email_follow_up_messages]) {
    for (const step of asList(list)) texts.push(step?.message, step?.body, step?.subject, step?.title);
  }
  return texts.some((t) => typeof t === "string" && usesDeckLink(t));
}
