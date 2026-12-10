/** Helpers to show the lead behind a booking and to link into the Outreach lead modal. */

export interface LeadFacts {
  name: string | null;
  email: string | null;
  headline: string | null;
}

/** The lead API answers camelCase or snake_case depending on the endpoint; read both. */
export function leadFacts(d: Record<string, any> | null | undefined): LeadFacts {
  if (!d) return { name: null, email: null, headline: null };
  const name = d.fullName ?? d.full_name ?? d.name ?? ([d.firstName ?? d.first_name, d.lastName ?? d.last_name].filter(Boolean).join(" ") || null);
  const title = d.title ?? d.headline ?? d.occupation ?? null;
  const company = d.company ?? d.company_name ?? null;
  return {
    name: name ? String(name) : null,
    email: d.email ? String(d.email) : null,
    headline: [title, company].filter(Boolean).join(" at ") || null,
  };
}

/**
 * The Outreach view with the lead's modal opened: `open` is the row id (the person id, or `lead:<id>` for a lead without a person)
 * and `q` makes sure that row is in the first page of the list.
 */
export function outreachLeadLink(b: { lead_id: string | null; person_id: string | null }, name: string): string | null {
  const open = b.person_id ?? (b.lead_id ? `lead:${b.lead_id}` : null);
  if (!open) return null;
  const sp = new URLSearchParams({ view: "outreach", q: name, open });
  return `/crm/people?${sp.toString()}`;
}
