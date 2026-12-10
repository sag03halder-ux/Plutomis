/**
 * One person across channels. A channel module (Messenger, Instagram, WhatsApp, X, Reddit, a lead ad, ...) calls THIS file to attach
 * an identifier it saw to a person, to find a person by an identifier, or to find or create the person for a set of identifiers.
 * Everything delegates to the CRM identity service (services/crm/identity.service.ts), which owns the rules: the unique index on
 * (workspace_id, kind, value_norm), merged people resolve to the survivor, an identifier owned by ANOTHER person is never moved
 * (that is a merge, applied by an owner or admin) and is reported as a conflict instead.
 *
 * Scoped ids (a Facebook page-scoped id, an Instagram account-scoped id) are stored as "<scope>:<id>", so the same number on two
 * pages is two different identifiers. WhatsApp numbers use the existing `phone` kind in strict E.164.
 *
 * Every statement is scoped by workspace_id. Nothing here contacts the person.
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { CHANNEL_ID_KINDS, isChannelKind, normaliseE164, scopedValue, SCOPED_KINDS } from "../../lib/channel-identifiers.js";
import { normalisePersonIdentifier, parseProfileUrl, PERSON_ID_KINDS, type PersonIdentifier, type PersonIdKind } from "../../lib/crm-identifiers.js";
import { currentPersonId, findPersonIdentifiers, resolvePerson, type ResolvePersonResult } from "./identity.service.js";

/**
 * What a channel module knows. `kind` is a person identifier kind, or "linkedin_url" for a profile URL (it becomes a slug, a provider
 * id or a Sales Navigator id). A scoped kind takes `scope` (page id / account id) plus `value` (the id), or `value` already as "<scope>:<id>".
 * `assume_e164` for a phone says the digits already carry the country code, the form WhatsApp uses ("14155550123").
 */
export type ChannelIdentifierInput = {
    kind: PersonIdKind | "linkedin_url";
    value: unknown;
    scope?: string | number | null;
    assume_e164?: boolean;
};

/** The normalised identifier, or null when the input is not a valid identifier of that kind. */
export function channelIdentifier(input: ChannelIdentifierInput): PersonIdentifier | null {
    if (!input || typeof input !== "object") return null;
    if (input.kind === "linkedin_url") {
        const ref = parseProfileUrl(input.value);
        return ref ? { kind: ref.kind, value_norm: ref.value } : null;
    }
    if (!(PERSON_ID_KINDS as readonly string[]).includes(input.kind)) return null;
    const kind = input.kind;
    let raw: unknown = input.value;
    if (isChannelKind(kind) && (SCOPED_KINDS as readonly string[]).includes(kind)) {
        // a scope given separately is joined to the id; without one the value must already be "<scope>:<id>"
        if (input.scope != null && input.scope !== "") raw = scopedValue(input.scope, input.value);
        if (raw === null) return null;
    }
    if (kind === "phone" && input.assume_e164) {
        const e164 = normaliseE164(raw, { assumeInternational: true });
        return e164 ? { kind, value_norm: e164 } : null;
    }
    const norm = normalisePersonIdentifier(kind, raw);
    return norm ? { kind, value_norm: norm } : null;
}

/** Thrown before anything is written when person_identifiers.kind does not hold a kind yet (migration 226 not applied). */
export class UnsupportedIdentifierKindError extends Error {
    code = "unsupported_kind" as const;
    kinds: string[];
    constructor(kinds: string[]) {
        super(`person_identifiers.kind does not accept ${kinds.join(", ")} yet: apply migration 226`);
        this.name = "UnsupportedIdentifierKindError";
        this.kinds = kinds;
    }
}

// INSERT IGNORE on a MariaDB in non-strict mode stores '' for an enum value the column lacks (with a warning only), and that row survives
// the migration. So the column's definition is checked first. Cached for a minute either way: applying 226 needs no restart.
const KIND_CACHE_MS = 60_000;
let kindCache: { at: number; kinds: Set<string> } | null = null;

export function resetKindCacheForTests(): void {
    kindCache = null;
}

async function supportedChannelKinds(now = Date.now()): Promise<Set<string>> {
    if (kindCache && now - kindCache.at < KIND_CACHE_MS) return kindCache.kinds;
    const row = (await queryOne(
        `SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'person_identifiers' AND COLUMN_NAME = 'kind'`,
    )) as { column_type?: string; COLUMN_TYPE?: string } | null;
    const type = String(row?.column_type ?? row?.COLUMN_TYPE ?? "");
    const kinds = new Set(CHANNEL_ID_KINDS.filter((k) => type.includes(`'${k}'`)));
    kindCache = { at: now, kinds };
    return kinds;
}

/** Throws UnsupportedIdentifierKindError when any of these identifiers has a channel kind the database cannot store yet. */
async function assertKindsStorable(ids: PersonIdentifier[]): Promise<void> {
    const wanted = [...new Set(ids.map((i) => i.kind).filter(isChannelKind))];
    if (wanted.length === 0) return;
    const have = await supportedChannelKinds();
    const missing = wanted.filter((k) => !have.has(k));
    if (missing.length > 0) throw new UnsupportedIdentifierKindError(missing);
}

export type AttachChannelResult =
    | { status: "attached" | "already_attached"; person_id: string }
    | { status: "conflict"; person_id: string; owner_person_id: string }
    | { status: "invalid" | "person_not_found" };

/**
 * Attach one identifier to a person (merged people resolve to the survivor first). Idempotent. If the identifier already belongs to a
 * DIFFERENT current person it is left where it is and reported as a conflict (a suggestion to merge, never acted on).
 */
export async function attachChannelIdentifier(workspaceId: string, personId: string, input: ChannelIdentifierInput): Promise<AttachChannelResult> {
    if (!workspaceId) throw new Error("workspace_id is required");
    const id = channelIdentifier(input);
    if (!id) return { status: "invalid" };
    const survivor = await currentPersonId(workspaceId, personId);
    if (!survivor) return { status: "person_not_found" };

    await assertKindsStorable([id]);
    const owner = await ownerOf(workspaceId, id);
    if (owner) return owner === survivor ? { status: "already_attached", person_id: survivor } : { status: "conflict", person_id: survivor, owner_person_id: owner };

    await execute(`INSERT IGNORE INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (?, ?, ?, ?, ?)`, [
        randomUUID(), workspaceId, survivor, id.kind, id.value_norm,
    ]);
    // belt and braces after the enum check above: read the row back instead of trusting INSERT IGNORE
    const after = await ownerOf(workspaceId, id);
    if (!after) throw new Error(`Identifier of kind ${id.kind} was not stored: is migration 226 applied?`);
    if (after !== survivor) return { status: "conflict", person_id: survivor, owner_person_id: after };
    return { status: "attached", person_id: survivor };
}

/** The current (survivor) person that owns this identifier in the workspace, or null. */
export async function findPersonByChannelIdentifier(workspaceId: string, input: ChannelIdentifierInput): Promise<string | null> {
    if (!workspaceId) throw new Error("workspace_id is required");
    const id = channelIdentifier(input);
    return id ? ownerOf(workspaceId, id) : null;
}

async function ownerOf(workspaceId: string, id: PersonIdentifier): Promise<string | null> {
    const rows = await findPersonIdentifiers(workspaceId, [id]);
    const row = rows[0];
    return row ? currentPersonId(workspaceId, row.person_id) : null;
}

export type ResolveChannelResult = ResolvePersonResult & { invalid_inputs: number };

/**
 * Find or create the person for what a channel saw (a PSID plus a name, an X id plus a handle, a WhatsApp number, ...). Inputs that are not
 * valid identifiers are dropped and counted; null when nothing valid is left. `opts` goes to resolvePerson as is (profile, source, and
 * whatever options it grows, for example `hidden`).
 */
export async function resolveChannelPerson(
    workspaceId: string,
    inputs: ChannelIdentifierInput[],
    opts: Parameters<typeof resolvePerson>[2] = {},
): Promise<ResolveChannelResult | null> {
    if (!workspaceId) throw new Error("workspace_id is required");
    const ids: PersonIdentifier[] = [];
    let invalid = 0;
    for (const input of inputs) {
        const id = channelIdentifier(input);
        if (id) ids.push(id);
        else invalid++;
    }
    if (ids.length === 0) return null;
    // before resolvePerson: it creates the person first, and a person whose identifier cannot be stored would be left behind as an orphan
    await assertKindsStorable(ids);
    const res = await resolvePerson(workspaceId, ids, { source: "channel", ...opts });
    if (!res) return null;
    // the same read-back as attach: a swallowed insert must not look like success
    for (const id of ids) {
        if (!(await findPersonIdentifiers(workspaceId, [id])).length) throw new Error(`Identifier of kind ${id.kind} was not stored: is migration 226 applied?`);
    }
    return { ...res, invalid_inputs: invalid };
}
