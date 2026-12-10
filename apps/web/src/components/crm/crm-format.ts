import { formatDistanceToNowStrict, isToday, isYesterday, format } from "date-fns";
import type { PropertyDefinition, PropertyValue, TimelineEvent } from "@/lib/api/crm-api";
import { safeLinkedInUrl } from "@/lib/safe-link";

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return ((parts[0]![0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : "")).toUpperCase();
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Never";
  return `${formatDistanceToNowStrict(d)} ago`;
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? "" : format(d, "d MMM yyyy");
}

export function formatMoney(value: number | null | undefined, currency = "USD"): string {
  if (value === null || value === undefined) return "No value";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 0 }).format(value);
  } catch {
    return `${value.toLocaleString()} ${currency}`;
  }
}

export function dayHeading(iso: string): string {
  const d = new Date(iso);
  if (isToday(d)) return "Today";
  if (isYesterday(d)) return "Yesterday";
  return format(d, "EEEE, d MMM yyyy");
}

export const IDENTIFIER_LABELS: Record<string, string> = {
  linkedin_provider_id: "LinkedIn id",
  member_urn: "Member urn",
  linkedin_slug: "LinkedIn profile",
  sales_nav_id: "Sales Navigator id",
  email: "Email",
  phone: "Phone",
  linkedin_company_id: "LinkedIn company id",
  domain: "Domain",
  name_alt: "Also known as",
};

export function linkedinProfileUrl(p: { profile_url: string | null; identifiers?: { kind: string; value: string }[] }): string | null {
  const direct = safeLinkedInUrl(p.profile_url);
  if (direct) return direct;
  const slug = p.identifiers?.find((i) => i.kind === "linkedin_slug")?.value;
  return slug ? `https://www.linkedin.com/in/${encodeURIComponent(slug)}` : null;
}

/** Plain words for the closed activity vocabulary. */
export const ACTION_LABELS: Record<string, string> = {
  created: "Created",
  updated: "Updated",
  property_changed: "Changed a property",
  status_changed: "Changed status",
  note_added: "Added a note",
  task_created: "Created a task",
  task_done: "Completed a task",
  call_logged: "Logged a call",
  linkedin_connection_sent: "Connection request sent",
  linkedin_connection_accepted: "Accepted the connection request",
  linkedin_message_sent: "Message sent",
  linkedin_message_received: "Message received",
  inmail_sent: "InMail sent",
  email_sent: "Email sent",
  email_received: "Email received",
  lead_added_to_campaign: "Added to a campaign",
  lead_replied: "Replied",
  merged: "Merged with a duplicate",
  suppressed: "Suppressed",
  agent_proposed: "Agent proposed a change",
  agent_applied: "Agent applied a change",
};

/** Text for one property value, using option labels and member names. */
export function propertyValueText(def: PropertyDefinition | undefined, value: unknown, memberName?: (id: string) => string): string {
  if (value === null || value === undefined || value === "") return "Empty";
  if (!def) return String(value);
  switch (def.data_type) {
    case "boolean":
      return value ? "Yes" : "No";
    case "select":
      return def.options.find((o) => o.id === value)?.label ?? "Removed option";
    case "multi_select":
      return Array.isArray(value) ? value.map((v) => def.options.find((o) => o.id === v)?.label ?? "Removed option").join(", ") || "Empty" : String(value);
    case "user":
      return memberName ? memberName(String(value)) : String(value);
    case "date":
      return formatDay(String(value));
    case "number":
      return Number(value).toLocaleString();
    default:
      return String(value);
  }
}

export interface EventText {
  title: string;
  detail: string | null;
}

export function describeEvent(e: TimelineEvent, defs: PropertyDefinition[], memberName: (id: string) => string): EventText {
  const p = (e.payload ?? {}) as Record<string, any>;
  const campaign = p.campaign_name ? `${p.campaign_name}` : null;
  if (e.action === "note_added" && p.kind === "meeting_note") return { title: "Call notes added", detail: typeof p.title === "string" ? p.title : null };
  switch (e.action) {
    case "property_changed": {
      const def = defs.find((d) => d.id === p.property_id);
      const label = p.label ?? def?.label ?? "a property";
      return { title: `Changed ${label}`, detail: `${propertyValueText(def, p.before, memberName)} to ${propertyValueText(def, p.after, memberName)}` };
    }
    case "updated": {
      if (p.merge_undone) return { title: "Merge undone", detail: null };
      const fields = p.changes ? Object.keys(p.changes).map((f) => f.replace(/_/g, " ")) : p.tags ? ["tags"] : [];
      return { title: "Updated the record", detail: fields.length ? fields.join(", ") : null };
    }
    case "merged":
      return { title: ACTION_LABELS.merged!, detail: null };
    case "status_changed":
      return { title: `Deal moved to ${p.to ?? "a new stage"}`, detail: p.from ? `From ${p.from}` : null };
    case "created":
      return { title: p.title ? `Deal created: ${p.title}` : "Created", detail: p.stage ?? null };
    default:
      return { title: ACTION_LABELS[e.action] ?? e.action.replace(/_/g, " "), detail: campaign };
  }
}

export type PropertyDisplay = PropertyValue;
