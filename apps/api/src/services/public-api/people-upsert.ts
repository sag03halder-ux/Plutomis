/**
 * Create or update a person for the public API, by email and/or LinkedIn URL, through the CRM identity resolver (services/crm/identity.service.ts).
 * Fill-only, like every other importer: a field that is already set is never overwritten by the API (a person may have edited it). The CRM
 * timeline gets one `contact.created` event for a NEW person (source "public_api", idempotent by person id), which webhook subscribers see.
 */
import { currentPersonId, findPersonIdentifiers, resolveCompany, resolvePerson } from "../crm/identity.service.js";
import { companyKeyFromLead, companyDomain, normaliseEmail, normalisePersonIdentifier, parseProfileUrl, type PersonIdentifier } from "../../lib/crm-identifiers.js";
import { recordActivity } from "../activity.service.js";
import type { CrmContext } from "../crm/common.js";
import { requireWrite } from "../crm/common.js";
import { badRequest } from "./errors.js";

export interface PublicPersonInput {
    email?: string;
    linkedin_url?: string;
    full_name?: string;
    first_name?: string;
    last_name?: string;
    headline?: string;
    location?: string;
    company_name?: string;
    company_domain?: string;
}

/** The person this email belongs to (any of their emails), following merges; null when unknown. Scoped to the workspace. */
export async function findPersonIdByEmail(workspaceId: string, email: string): Promise<string | null> {
    const norm = normaliseEmail(email);
    if (!norm) return null;
    const rows = await findPersonIdentifiers(workspaceId, [{ kind: "email", value_norm: norm }]);
    return rows[0] ? currentPersonId(workspaceId, rows[0].person_id) : null;
}

export async function upsertPublicPerson(
    ctx: CrmContext,
    keyId: string,
    input: PublicPersonInput,
    log?: { warn?: (...a: any[]) => void },
): Promise<{ personId: string; created: boolean; conflictPersonIds: string[] }> {
    requireWrite(ctx);
    const identifiers: PersonIdentifier[] = [];
    let primaryEmail: string | null = null;
    if (input.email !== undefined && input.email.trim() !== "") {
        primaryEmail = normaliseEmail(input.email);
        if (!primaryEmail) throw badRequest("email is not a valid email address");
        identifiers.push({ kind: "email", value_norm: primaryEmail });
    }
    let profileUrl: string | null = null;
    if (input.linkedin_url !== undefined && input.linkedin_url.trim() !== "") {
        // parseProfileUrl finds "linkedin.com/in/" anywhere in the text, so the host is checked on a real URL first
        let host = "";
        try {
            const u = new URL(input.linkedin_url.trim());
            if (u.protocol === "https:" || u.protocol === "http:") host = u.hostname.toLowerCase();
        } catch { /* not a url */ }
        const ref = host === "linkedin.com" || host.endsWith(".linkedin.com") ? parseProfileUrl(input.linkedin_url) : null;
        const norm = ref ? normalisePersonIdentifier(ref.kind, ref.value) : null;
        if (!ref || !norm) throw badRequest("linkedin_url is not a LinkedIn profile address (https://www.linkedin.com/in/...)");
        identifiers.push({ kind: ref.kind, value_norm: norm });
        // stored in a fixed shape built from the parsed id, never the text the caller sent (it is shown as a link in the app)
        if (ref.kind !== "sales_nav_id") profileUrl = `https://www.linkedin.com/in/${encodeURIComponent(norm)}`;
    }
    if (identifiers.length === 0) throw badRequest("Send an email or a linkedin_url to identify the person");

    const first = input.first_name?.trim() || null;
    const last = input.last_name?.trim() || null;
    const fullName = input.full_name?.trim() || [first, last].filter(Boolean).join(" ") || null;

    let companyId: string | null = null;
    const companyKey = companyKeyFromLead({
        current_company: input.company_name,
        primary_domain: companyDomain(input.company_domain) ?? undefined,
        primary_domain_source: input.company_domain ? "company" : undefined,
    });
    if (companyKey) companyId = (await resolveCompany(ctx.workspaceId, companyKey))?.company_id ?? null;

    const result = await resolvePerson(ctx.workspaceId, identifiers, {
        source: "public_api",
        profile: {
            full_name: fullName, first_name: first, last_name: last, headline: input.headline ?? null, location: input.location ?? null,
            profile_url: profileUrl, company_id: companyId, company_name: input.company_name?.trim() || null, primary_email: primaryEmail,
        },
    });
    if (!result) throw badRequest("Send an email or a linkedin_url to identify the person");

    if (result.created) {
        try {
            await recordActivity(null, {
                workspace_id: ctx.workspaceId,
                actor_type: "system",
                actor_id: `api_key:${keyId}`,
                entity: { type: "person", id: result.person_id },
                action: "contact.created",
                payload: { source: "public_api", email: primaryEmail, linkedin_url: profileUrl },
                source: "public_api",
                source_ref: `person:${result.person_id}:created`,
            });
        } catch (err: any) {
            log?.warn?.({ err: err?.message }, "[PUBLIC_API] could not write the contact.created event");
        }
    }
    return { personId: result.person_id, created: result.created, conflictPersonIds: result.conflict_person_ids };
}
