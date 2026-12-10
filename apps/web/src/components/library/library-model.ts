/**
 * Pure helpers of the Message Library: grouping the list, turning a lead or a LinkedIn account into the sample the preview renders
 * with, how many sampled people have no value for a variable, and the starter templates of an empty library.
 */
import { TEMPLATE_TYPES, renderTemplate, type LeadSample, type SenderSample } from "@/lib/template-variables";
import type { MessageTemplateApiResponse } from "@/lib/api/templates-api";

type Loose = Record<string, any>;
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** A lead row from /leads (snake_case on the wire) as the sample the sender would build from it. */
export function leadToSample(l: Loose): LeadSample {
  const fullName = s(l.name) || s(l.full_name) || [s(l.first_name), s(l.last_name)].filter(Boolean).join(" ");
  return {
    firstName: s(l.first_name) || undefined,
    lastName: s(l.last_name) || undefined,
    fullName: fullName || undefined,
    company: s(l.current_company) || s(l.company) || undefined,
    headline: s(l.headline) || undefined,
    occupation: s(l.occupation) || s(l.role) || undefined,
    location: s(l.location) || undefined,
    timeAtCompany: s(l.time_at_current_company) || undefined,
  };
}

export function senderToSample(a: Loose | null | undefined): SenderSample {
  if (!a) return {};
  const fullName = s(a.account_name) || s(a.name) || [s(a.first_name), s(a.last_name)].filter(Boolean).join(" ");
  return { firstName: s(a.first_name) || undefined, lastName: s(a.last_name) || undefined, fullName: fullName || undefined, occupation: s(a.headline) || undefined, location: s(a.location) || undefined };
}

export const leadLabel = (l: Loose) => s(l.name) || [s(l.first_name), s(l.last_name)].filter(Boolean).join(" ") || "Unnamed";

export interface TemplateGroup { label: string; items: MessageTemplateApiResponse[] }

/** The list grouped by what the message is for, in a fixed order; groups with nothing in them are left out. */
export function groupTemplates(templates: MessageTemplateApiResponse[]): TemplateGroup[] {
  const order: string[] = [];
  const byGroup = new Map<string, MessageTemplateApiResponse[]>();
  for (const t of TEMPLATE_TYPES) if (!order.includes(t.group)) order.push(t.group);
  for (const t of templates) {
    const group = TEMPLATE_TYPES.find((x) => x.value === t.type)?.group ?? "Other";
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group)!.push(t);
  }
  const groups = [...order, "Other"].filter((g) => byGroup.get(g)?.length).map((g) => ({ label: g, items: byGroup.get(g)! }));
  return groups;
}

export function filterTemplates(templates: MessageTemplateApiResponse[], q: string, type: string): MessageTemplateApiResponse[] {
  const needle = q.trim().toLowerCase();
  return templates.filter((t) => (type === "all" || t.type === type) && (!needle || `${t.name ?? ""} ${t.message ?? ""} ${t.subject ?? ""}`.toLowerCase().includes(needle)));
}

/** For each variable the text uses that renders empty for some of the sampled people: how many. */
export function coverage(message: string, people: LeadSample[], sender: SenderSample): { token: string; empty: number; of: number }[] {
  if (people.length === 0) return [];
  const counts = new Map<string, number>();
  for (const p of people) for (const tok of renderTemplate(message, p, sender).missing) counts.set(tok, (counts.get(tok) ?? 0) + 1);
  return [...counts.entries()].map(([token, empty]) => ({ token, empty, of: people.length })).sort((a, b) => b.empty - a.empty);
}

export const STARTERS: { name: string; type: string; subject?: string; message: string }[] = [
  { name: "Short connection note", type: "connection_request", message: "Hi {{first_name}}, I came across your work at {{company}} and would like to connect." },
  { name: "First message after connecting", type: "follow_up", message: "Thanks for connecting, {{first_name}}. I help teams like {{company}} get more replies from LinkedIn outreach. Would it be useful if I sent over a short example?" },
  { name: "Gentle follow-up", type: "follow_up", message: "Hi {{first_name}}, a quick follow-up on my last message. If now is not the right time, tell me and I will not bring it up again." },
];

/** Same-name copy for Duplicate. */
export const copyName = (name: string | null | undefined) => `${name || "Untitled"} (copy)`;

export const idOf = (t: MessageTemplateApiResponse) => t.id || t.$id;
