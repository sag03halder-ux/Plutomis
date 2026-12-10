/**
 * Identity resolution for the CRM (migration 39): which person and which company does this set of identifiers belong to?
 *
 * resolvePerson / resolveCompany look the identifiers up in the workspace, attach to the match, or create the
 * record. The unique index on (workspace_id, kind, value_norm) is what makes concurrent imports safe: the first
 * identifier ("claim") is inserted with INSERT IGNORE, and a creator that loses that race deletes its new row and
 * uses the winner. Identifiers that already belong to a DIFFERENT person are never moved here (that is a merge,
 * which only a person with the owner or admin role can apply); they are reported as a conflict instead.
 *
 * Every statement is scoped by workspace_id. Nothing here contacts the person.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import {
    PERSON_KIND_STRENGTH,
    identifiersFromLead,
    companyKeyFromLead,
    normaliseEmail,
    sortIdentifiers,
    type CompanyIdentifier,
    type CompanyKey,
    type PersonIdentifier,
    type PersonIdKind,
} from "../../lib/crm-identifiers.js";

export type PersonProfile = {
    full_name?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    headline?: string | null;
    location?: string | null;
    avatar_url?: string | null;
    profile_url?: string | null;
    company_id?: string | null;
    company_name?: string | null;
    primary_email?: string | null;
    first_interaction_at?: Date | null;
    last_interaction_at?: Date | null;
};

export type ResolvePersonResult = {
    person_id: string;
    created: boolean;
    /** other people that own some of the identifiers: the same human, possibly. Suggestion for a merge, never acted on. */
    conflict_person_ids: string[];
    identifiers_attached: number;
};

const MAX_MERGE_CHAIN = 5;
const MAX_CLAIM_RETRIES = 3;

const clip = (v: string | null | undefined, n: number): string | null => {
    if (typeof v !== "string") return null;
    const t = v.trim();
    return t ? t.slice(0, n) : null;
};

/** Follows merged_into so an old id resolves to the person that absorbed it. */
export async function currentPersonId(workspaceId: string, personId: string): Promise<string | null> {
    let id = personId;
    for (let i = 0; i < MAX_MERGE_CHAIN; i++) {
        const row = (await queryOne(`SELECT id, merged_into FROM people WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId])) as
            | { id: string; merged_into: string | null }
            | null;
        if (!row) return null;
        if (!row.merged_into) return row.id;
        id = row.merged_into;
    }
    return id;
}

type IdRow = { person_id: string; kind: PersonIdKind; value_norm: string };

/** Which identifiers already exist in the workspace, and for which person. */
export async function findPersonIdentifiers(workspaceId: string, ids: PersonIdentifier[]): Promise<IdRow[]> {
    if (ids.length === 0) return [];
    const out: IdRow[] = [];
    for (let i = 0; i < ids.length; i += 300) {
        const chunk = ids.slice(i, i + 300);
        // OR of (kind AND value) pairs, not `(kind, value_norm) IN ((?, ?), ...)`: MariaDB 10.11 answers the tuple form with a
        // full scan of the workspace's identifiers (EXPLAIN type ALL), which made every lead cost O(people); the OR form
        // is a range read on person_identifiers_uq.
        const rows = (await query(
            `SELECT person_id, kind, value_norm FROM person_identifiers
         WHERE workspace_id = ? AND (${chunk.map(() => "(kind = ? AND value_norm = ?)").join(" OR ")})`,
            [workspaceId, ...chunk.flatMap((c) => [c.kind, c.value_norm])],
        )) as IdRow[];
        out.push(...rows);
    }
    return out;
}

async function insertPersonRow(workspaceId: string, id: string, profile: PersonProfile, source: string, hidden = false): Promise<void> {
    await execute(
        `INSERT INTO people (id, workspace_id, full_name, first_name, last_name, headline, location, avatar_url, profile_url,
        company_id, company_name, primary_email, source, first_interaction_at, last_interaction_at, hidden)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id, workspaceId, clip(profile.full_name, 255) ?? "", clip(profile.first_name, 255), clip(profile.last_name, 255),
            clip(profile.headline, 500), clip(profile.location, 255), clip(profile.avatar_url, 1000), clip(profile.profile_url, 1000),
            profile.company_id ?? null, clip(profile.company_name, 500), clip(profile.primary_email, 255), source,
            profile.first_interaction_at ?? null, profile.last_interaction_at ?? null, hidden ? 1 : 0,
        ],
    );
}

/** Fills only what is empty and widens the interaction window; never overwrites something a user edited. */
async function fillPerson(workspaceId: string, personId: string, p: PersonProfile): Promise<void> {
    await execute(
        `UPDATE people SET
        full_name = IF(full_name = '', ?, full_name),
        first_name = COALESCE(first_name, ?), last_name = COALESCE(last_name, ?),
        headline = COALESCE(headline, ?), location = COALESCE(location, ?),
        avatar_url = COALESCE(avatar_url, ?), profile_url = COALESCE(profile_url, ?),
        company_id = COALESCE(company_id, ?), company_name = COALESCE(company_name, ?),
        primary_email = COALESCE(primary_email, ?),
        first_interaction_at = IF(? IS NOT NULL AND (first_interaction_at IS NULL OR first_interaction_at > ?), ?, first_interaction_at),
        last_interaction_at = IF(? IS NOT NULL AND (last_interaction_at IS NULL OR last_interaction_at < ?), ?, last_interaction_at)
       WHERE id = ? AND workspace_id = ?`,
        [
            clip(p.full_name, 255) ?? "", clip(p.first_name, 255), clip(p.last_name, 255), clip(p.headline, 500), clip(p.location, 255),
            clip(p.avatar_url, 1000), clip(p.profile_url, 1000), p.company_id ?? null, clip(p.company_name, 500), clip(p.primary_email, 255),
            p.first_interaction_at ?? null, p.first_interaction_at ?? null, p.first_interaction_at ?? null,
            p.last_interaction_at ?? null, p.last_interaction_at ?? null, p.last_interaction_at ?? null,
            personId, workspaceId,
        ],
    );
}

async function attachIdentifier(workspaceId: string, personId: string, id: PersonIdentifier): Promise<boolean> {
    const res = await execute(
        `INSERT IGNORE INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (?, ?, ?, ?, ?)`,
        [randomUUID(), workspaceId, personId, id.kind, id.value_norm],
    );
    return (res.affectedRows ?? 0) > 0;
}

/**
 * Find or create the person for these identifiers. Returns null when there is nothing to identify them by.
 * Safe to call concurrently for the same identifiers: both callers end up with the same person.
 */
export async function resolvePerson(
    workspaceId: string,
    identifiers: PersonIdentifier[],
    opts: { profile?: PersonProfile; source?: string; /** create a NEW person already hidden (members do not see them); an existing person is left as it is. Default false. */ hidden?: boolean } = {},
): Promise<ResolvePersonResult | null> {
    if (!workspaceId) throw new Error("workspace_id is required");
    const ids = sortIdentifiers(dedupe(identifiers));
    if (ids.length === 0) return null;
    const profile = opts.profile ?? {};

    for (let attempt = 0; attempt < MAX_CLAIM_RETRIES; attempt++) {
        const rows = await findPersonIdentifiers(workspaceId, ids);
        if (rows.length > 0) {
            // one candidate per current person; the strongest matching identifier decides which one wins
            const best = new Map<string, number>();
            for (const r of rows) {
                const current = (await currentPersonId(workspaceId, r.person_id)) ?? null;
                if (!current) continue;
                const s = PERSON_KIND_STRENGTH[r.kind];
                if (!best.has(current) || s < best.get(current)!) best.set(current, s);
            }
            if (best.size > 0) {
                const ordered = [...best.entries()].sort((a, b) => a[1] - b[1]);
                const winner = ordered[0]![0];
                const owned = new Set(rows.map((r) => `${r.kind}|${r.value_norm}`));
                let attached = 0;
                for (const id of ids) {
                    if (owned.has(`${id.kind}|${id.value_norm}`)) continue;
                    if (await attachIdentifier(workspaceId, winner, id)) attached++;
                }
                if (opts.profile) await fillPerson(workspaceId, winner, profile);
                return { person_id: winner, created: false, conflict_person_ids: ordered.slice(1).map(([id]) => id), identifiers_attached: attached };
            }
        }
        // No match: create, then claim the strongest identifier. Losing the claim means someone else just created them.
        const personId = randomUUID();
        await insertPersonRow(workspaceId, personId, profile, opts.source ?? "import", opts.hidden === true);
        const claimed = await attachIdentifier(workspaceId, personId, ids[0]!);
        if (!claimed) {
            await execute(`DELETE FROM people WHERE id = ? AND workspace_id = ?`, [personId, workspaceId]);
            continue;
        }
        let attached = 1;
        for (const id of ids.slice(1)) if (await attachIdentifier(workspaceId, personId, id)) attached++;
        return { person_id: personId, created: true, conflict_person_ids: [], identifiers_attached: attached };
    }
    throw new Error("Could not resolve a person after repeated identifier races");
}

function dedupe(ids: PersonIdentifier[]): PersonIdentifier[] {
    return [...new Map(ids.map((i) => [`${i.kind}|${i.value_norm}`, i])).values()];
}

// --------------------------------------------------------------------------------------------------- companies

export type ResolveCompanyResult = { company_id: string; created: boolean };

type CompanyIdRow = { company_id: string; kind: CompanyIdentifier["kind"]; value_norm: string };

const COMPANY_STRENGTH: Record<CompanyIdentifier["kind"], number> = { linkedin_company_id: 0, domain: 1, name_alt: 2 };

export async function findCompanyIdentifiers(workspaceId: string, ids: CompanyIdentifier[]): Promise<CompanyIdRow[]> {
    if (ids.length === 0) return [];
    return (await query(
        `SELECT company_id, kind, value_norm FROM company_identifiers
       WHERE workspace_id = ? AND (${ids.map(() => "(kind = ? AND value_norm = ?)").join(" OR ")})`,
        [workspaceId, ...ids.flatMap((c) => [c.kind, c.value_norm])],
    )) as CompanyIdRow[];
}

async function attachCompanyIdentifier(workspaceId: string, companyId: string, id: CompanyIdentifier): Promise<boolean> {
    const res = await execute(
        `INSERT IGNORE INTO company_identifiers (id, workspace_id, company_id, kind, value_norm) VALUES (?, ?, ?, ?, ?)`,
        [randomUUID(), workspaceId, companyId, id.kind, id.value_norm],
    );
    return (res.affectedRows ?? 0) > 0;
}

/**
 * Find or create the company. A name only identifies a company that has no LinkedIn id and no domain: two different
 * "Acme" with different domains must stay two companies, so a name is never used to attach a company that has a
 * stronger identifier of its own.
 */
export async function resolveCompany(workspaceId: string, key: CompanyKey | null): Promise<ResolveCompanyResult | null> {
    if (!workspaceId) throw new Error("workspace_id is required");
    if (!key || key.identifiers.length === 0) return null;
    const strong = key.identifiers.filter((i) => i.kind !== "name_alt");
    const names = key.identifiers.filter((i) => i.kind === "name_alt");
    const lookup = key.name_only ? names : strong;
    const ordered = [...key.identifiers].sort((a, b) => COMPANY_STRENGTH[a.kind] - COMPANY_STRENGTH[b.kind]);

    for (let attempt = 0; attempt < MAX_CLAIM_RETRIES; attempt++) {
        const rows = await findCompanyIdentifiers(workspaceId, lookup);
        if (rows.length > 0) {
            const winner = [...rows].sort((a, b) => COMPANY_STRENGTH[a.kind] - COMPANY_STRENGTH[b.kind])[0]!.company_id;
            const owned = new Set(rows.map((r) => `${r.kind}|${r.value_norm}`));
            for (const id of key.identifiers) if (!owned.has(`${id.kind}|${id.value_norm}`)) await attachCompanyIdentifier(workspaceId, winner, id);
            await execute(
                `UPDATE companies SET name = IF(name = '', ?, name), domain = COALESCE(domain, ?), linkedin_company_id = COALESCE(linkedin_company_id, ?),
            website = COALESCE(website, ?) WHERE id = ? AND workspace_id = ?`,
                [clip(key.name, 255) ?? "", key.domain, key.linkedin_company_id, key.website, winner, workspaceId],
            );
            return { company_id: winner, created: false };
        }
        if (!key.name_only && names.length > 0) {
            // a company known only by its name so far (no id, no domain) is the same company once a stronger id shows up
            const nameRows = await findCompanyIdentifiers(workspaceId, names);
            for (const nr of nameRows) {
                const weak = (await queryOne(`SELECT id FROM companies WHERE id = ? AND workspace_id = ? AND domain IS NULL AND linkedin_company_id IS NULL LIMIT 1`, [nr.company_id, workspaceId])) as { id: string } | null;
                if (!weak) continue;
                await execute(
                    `UPDATE companies SET domain = ?, linkedin_company_id = ?, website = COALESCE(website, ?) WHERE id = ? AND workspace_id = ? AND domain IS NULL AND linkedin_company_id IS NULL`,
                    [key.domain, key.linkedin_company_id, key.website, weak.id, workspaceId],
                );
                for (const id of key.identifiers) await attachCompanyIdentifier(workspaceId, weak.id, id);
                return { company_id: weak.id, created: false };
            }
        }
        const companyId = randomUUID();
        await execute(
            `INSERT INTO companies (id, workspace_id, name, domain, linkedin_company_id, website, source) VALUES (?, ?, ?, ?, ?, ?, 'backfill')`,
            [companyId, workspaceId, clip(key.name, 255) ?? "", key.domain, key.linkedin_company_id, key.website],
        );
        const first = key.name_only ? names[0]! : ordered.find((i) => i.kind !== "name_alt")!;
        if (!(await attachCompanyIdentifier(workspaceId, companyId, first))) {
            await execute(`DELETE FROM companies WHERE id = ? AND workspace_id = ?`, [companyId, workspaceId]);
            continue;
        }
        for (const id of ordered) if (id !== first) await attachCompanyIdentifier(workspaceId, companyId, id);
        return { company_id: companyId, created: true };
    }
    throw new Error("Could not resolve a company after repeated identifier races");
}

// ------------------------------------------------------------------------------------------------------ leads

export type LeadRow = Record<string, any> & { id: string; workspace_id: string };

const toDate = (v: unknown): Date | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v as string);
    return Number.isNaN(d.getTime()) ? null : d;
};

/** First and last time anything happened with this lead, from the dates the cron paths already write. */
export function interactionWindow(lead: LeadRow): { first: Date | null; last: Date | null } {
    const dates = [lead.sent_date, lead.accepted_date, lead.response_date, lead.last_follow_up_date, lead.inmail_sent_date, lead.last_engagement_at, lead.profile_viewed_date]
        .map(toDate)
        .filter((d): d is Date => !!d)
        .sort((a, b) => a.getTime() - b.getTime());
    return { first: dates[0] ?? null, last: dates[dates.length - 1] ?? null };
}

export function profileFromLead(lead: LeadRow, companyId: string | null): PersonProfile {
    const win = interactionWindow(lead);
    return {
        full_name: lead.name,
        first_name: lead.first_name,
        last_name: lead.last_name,
        headline: lead.headline || lead.occupation,
        location: lead.location,
        avatar_url: lead.profile_picture_url,
        profile_url: lead.profile_url,
        company_id: companyId,
        company_name: lead.current_company,
        primary_email: normaliseEmail(lead.email),
        first_interaction_at: win.first,
        last_interaction_at: win.last,
    };
}

export type EnsureLeadResult =
    | { status: "no_identifiers" }
    | { status: "linked"; person_id: string; created: boolean; company_id: string | null; company_created: boolean; conflict_person_ids: string[] };

/** The one function the backfill and (later) the import paths call: lead row in, person and company resolved, lead linked. */
export async function ensurePersonForLead(workspaceId: string, lead: LeadRow, opts: { source?: string } = {}): Promise<EnsureLeadResult> {
    const ids = identifiersFromLead(lead);
    if (ids.length === 0) return { status: "no_identifiers" };
    const company = await resolveCompany(workspaceId, companyKeyFromLead(lead));
    const person = await resolvePerson(workspaceId, ids, { profile: profileFromLead(lead, company?.company_id ?? null), source: opts.source ?? "backfill" });
    if (!person) return { status: "no_identifiers" };
    await execute(`UPDATE leads SET person_id = ? WHERE id = ? AND workspace_id = ? AND person_id IS NULL`, [person.person_id, lead.id, workspaceId]);
    return {
        status: "linked",
        person_id: person.person_id,
        created: person.created,
        company_id: company?.company_id ?? null,
        company_created: company?.created ?? false,
        conflict_person_ids: person.conflict_person_ids,
    };
}
