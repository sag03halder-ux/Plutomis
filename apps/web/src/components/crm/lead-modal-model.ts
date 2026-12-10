import { daysSince } from "@/lib/lead-status";
import { linkedinProfileUrl } from "@/components/crm/crm-format";
import type { OutreachLead, PersonDetail, PersonRow } from "@/lib/api/crm-api";

/**
 * What the lead modal shows, assembled from the Outreach row (the lead tracker side) and the person record (the CRM side).
 * Pure, so the rules (who is editable, which dates, when "waiting N days" shows) are tested without rendering.
 */

export const IGNORED = "ignored";
/** A request that has had no answer for this long gets the "waiting N days" note (the same threshold the old expanded row used). */
export const WAITING_NOTE_DAYS = 7;

export interface LeadBlockModel {
  id: string;
  /** The campaign name, else the lead sheet name. */
  title: string;
  /** The lead sheet name under a campaign title. */
  subtitle: string | null;
  campaignId: string | null;
  campaignName: string | null;
  sheetId: string | null;
  sheetName: string | null;
  status: string;
  ignored: boolean;
  messagesSent: number;
  /** Days a sent connection request has waited; null unless the lead is still in "Request sent". */
  waitingDays: number | null;
  /** Dated events present on the row, oldest first: added, request sent, accepted, replied, last activity. */
  dates: Array<{ key: string; label: string; at: string }>;
  lastActivity: { label: string; at: string | null };
  score: number | null;
  grade: string | null;
  /** The row as the API sent it (the lead view reads the rest from the full record). */
  lead: OutreachLead;
}

const DATE_FIELDS: Array<[string, string, string]> = [
  ["added", "Added", "created_at"],
  ["sent", "Request sent", "sent_date"],
  ["accepted", "Accepted", "accepted_date"],
  ["replied", "Replied", "response_date"],
];

export function assembleLeadBlock(lead: OutreachLead, now: number = Date.now()): LeadBlockModel {
  const waiting = lead.status === "connection_sent" ? daysSince(lead.sent_date, now) : null;
  const dates = DATE_FIELDS.flatMap(([key, label, field]) => (lead[field] ? [{ key, label, at: String(lead[field]) }] : []))
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  return {
    id: lead.id,
    title: lead.campaign_name ?? lead.sheet_name ?? "No campaign",
    subtitle: lead.campaign_name && lead.sheet_name ? lead.sheet_name : null,
    campaignId: lead.campaign_id ?? null,
    campaignName: lead.campaign_name ?? null,
    sheetId: lead.lead_sheet_id ?? null,
    sheetName: lead.sheet_name ?? null,
    status: lead.status,
    ignored: lead.status === IGNORED,
    messagesSent: lead.messages_sent ?? 0,
    waitingDays: waiting !== null && waiting >= WAITING_NOTE_DAYS ? waiting : null,
    dates,
    lastActivity: { label: lead.last_activity_label, at: lead.last_activity_at },
    score: typeof lead.total_score === "number" ? lead.total_score : null,
    grade: lead.score_grade ?? null,
    lead,
  };
}

export const assembleLeadBlocks = (row: Pick<PersonRow, "outreach">, now?: number): LeadBlockModel[] => (row.outreach?.leads ?? []).map((l) => assembleLeadBlock(l, now));

export interface ModalHeader {
  name: string;
  subtitle: string;
  avatarUrl: string | null;
  linkedinUrl: string | null;
  /** The person page, for people who have one. */
  recordPath: string | null;
  noProfile: boolean;
}

export function assembleHeader(row: PersonRow, detail?: PersonDetail | null): ModalHeader {
  const noProfile = !!row.unlinked;
  const lead = row.outreach?.leads?.[0];
  const company = detail?.company_detail?.name ?? row.company?.name ?? row.company_name ?? lead?.current_company ?? null;
  return {
    name: row.full_name || (noProfile ? "Unknown" : "Unnamed"),
    subtitle: [row.headline ?? lead?.headline ?? null, company].filter(Boolean).join(" · "),
    avatarUrl: row.avatar_url ?? lead?.profile_picture_url ?? null,
    linkedinUrl: linkedinProfileUrl({ profile_url: detail?.profile_url ?? row.profile_url ?? lead?.profile_url ?? null, identifiers: detail?.identifiers }),
    recordPath: noProfile ? null : `/crm/people/${row.id}`,
    noProfile,
  };
}

export type CrmAccess =
  /** The person has a record and the caller may change it. */
  | { kind: "editable" }
  /** The person has a record but the caller's role is read-only. */
  | { kind: "read_only"; reason: string }
  /** A lead without a LinkedIn profile id or email: there is no person to edit yet. */
  | { kind: "no_record"; reason: string };

export function crmAccess(row: Pick<PersonRow, "unlinked">, canWrite: boolean): CrmAccess {
  if (row.unlinked) {
    return { kind: "no_record", reason: "The CRM details become editable once this lead has a LinkedIn profile id or an email, because that is how a person record is created." };
  }
  if (!canWrite) return { kind: "read_only", reason: "Your role in this workspace can look at these details but not change them." };
  return { kind: "editable" };
}

/** The lead actions a role may use: viewers none, members ignore, only the workspace owner deletes (the API rule for deleting leads). */
export function leadActionsFor(role: string | null, canWrite: boolean): { ignore: boolean; delete: boolean } {
  return { ignore: canWrite, delete: role === "owner" };
}

/** The row before or after `id` in the table, or null at the ends (the modal's arrow keys). */
export function neighbourRow<T extends { id: string }>(rows: T[], id: string | null, dir: -1 | 1): T | null {
  if (!id) return null;
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return null;
  return rows[i + dir] ?? null;
}

/** Keys must not move the modal while the user types or a menu is open. */
export function isTypingTarget(el: EventTarget | null): boolean {
  const e = el as HTMLElement | null;
  if (!e || typeof e.tagName !== "string") return false;
  const tag = e.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || e.isContentEditable || e.getAttribute?.("role") === "combobox" || !!e.closest?.("[role=listbox],[role=menu],[role=dialog][data-nested]");
}

export const MODAL_SECTIONS = [
  { id: "outreach", label: "Outreach" },
  { id: "meetings", label: "Meetings and notes" },
  { id: "email", label: "Email" },
  { id: "crm", label: "CRM" },
  { id: "profile", label: "Profile" },
  { id: "actions", label: "Actions" },
] as const;
export type ModalSectionId = (typeof MODAL_SECTIONS)[number]["id"];

/**
 * The sections to show. Outreach and Actions need a lead; a person with no lead yet still has Meetings and notes (a meeting is found by
 * the person) and Email, both of which need a person record. A lead without a record shows CRM (to say why it is not editable) and its profile.
 */
export function visibleSections(row: Pick<PersonRow, "outreach" | "unlinked">, canAct: boolean): ModalSectionId[] {
  const hasLeads = (row.outreach?.leads?.length ?? 0) > 0;
  const hasPerson = !row.unlinked;
  return MODAL_SECTIONS.map((s) => s.id).filter((id) => {
    if (id === "outreach") return hasLeads;
    if (id === "actions") return hasLeads && canAct;
    if (id === "meetings") return hasLeads || hasPerson;
    if (id === "email") return hasPerson || hasLeads;
    return true;
  });
}

export type LeadAction = "ignore" | "unignore" | "delete";

/** The body of POST /api/v1/leads/bulk-action for one lead (the endpoint the Audience page uses, here with a single id); null when the lead has no sheet. */
export function leadActionRequest(action: LeadAction, block: Pick<LeadBlockModel, "id" | "sheetId">): { lead_sheet_id: string; action: LeadAction; lead_ids: string[] } | null {
  return block.sheetId ? { lead_sheet_id: block.sheetId, action, lead_ids: [block.id] } : null;
}
