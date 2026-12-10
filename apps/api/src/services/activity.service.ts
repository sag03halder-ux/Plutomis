/**
 * activity_events: the user-facing history of what changed (migration 35).
 *
 * record() is idempotent per (workspace_id, source, source_ref): a webhook retry or a replay returns the first
 * event instead of writing a second one. One event attaches to its primary object plus any number of related
 * objects through activity_event_entities, so a reply shows on the person, the company and the campaign alike.
 *
 * This is separate from the agent ledger (agent_actions), which audits decisions. One action may write both.
 * Every id is verified to belong to the workspace; every query is scoped by workspace_id.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { ACTIVITY_ACTIONS, ACTOR_TYPES, isEntityType, type ActorType } from "@plutomis/shared-constants";
import { assertEntitiesInWorkspace, EntityRefError, type EntityRef } from "../lib/entity-resolvers.js";
import { randomUUID } from "node:crypto";

export type ActivityEventInput = {
    workspace_id: string;
    actor_type: ActorType;
    /** user id for 'user'; the agent's name for 'agent'; a contact reference for 'contact'; empty for 'system' */
    actor_id?: string | null;
    /** required when actor_type is 'agent': the person the agent acted for */
    on_behalf_of_user_id?: string | null;
    entity: EntityRef;
    /** other objects the event should show up on (the primary entity is always included) */
    also?: EntityRef[];
    action: string;
    payload?: Record<string, unknown> | null;
    occurred_at?: Date | string;
    /** which producer wrote it, for example "unipile_webhook" or "task_service" */
    source: string;
    /** that producer's own id for the event; together with source it makes record() idempotent */
    source_ref: string;
};

const MAX_ALSO = 20;
const MAX_PAYLOAD_BYTES = 8 * 1024;

function invalid(message: string): never {
    throw new EntityRefError("invalid_entity", message);
}

/** Writes the event once. Returns the event id and whether this call created it. */
export async function recordActivity(_db: unknown, input: ActivityEventInput, _log?: unknown): Promise<{ id: string; created: boolean }> {
    if (!input.workspace_id) invalid("workspace_id is required");
    if (!(ACTOR_TYPES as readonly string[]).includes(input.actor_type)) invalid(`Unknown actor type: ${String(input.actor_type)}`);
    if (!(ACTIVITY_ACTIONS as readonly string[]).includes(input.action)) invalid(`Unknown activity action: ${String(input.action)}`);
    if (input.actor_type === "agent" && !input.on_behalf_of_user_id) invalid("An agent event needs on_behalf_of_user_id");
    if (input.actor_type === "user" && !input.actor_id) invalid("A user event needs actor_id");
    if (!input.source || input.source.length > 48) invalid("source is required (at most 48 characters)");
    if (!input.source_ref || input.source_ref.length > 191) invalid("source_ref is required (at most 191 characters)");

    const also = input.also ?? [];
    if (also.length > MAX_ALSO) invalid(`Too many related objects (limit ${MAX_ALSO})`);
    const all = new Map<string, EntityRef>();
    for (const ref of [input.entity, ...also]) {
        if (!ref || !isEntityType(ref.type)) invalid("Unknown entity type");
        all.set(`${ref.type}/${ref.id}`, { type: ref.type, id: ref.id });
    }
    await assertEntitiesInWorkspace(input.workspace_id, [...all.values()]);

    let payload: string | null = null;
    if (input.payload) {
        payload = JSON.stringify(input.payload);
        if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) invalid("payload is too large");
    }
    const occurredAt = input.occurred_at ? new Date(input.occurred_at) : new Date();
    if (Number.isNaN(occurredAt.getTime())) invalid("occurred_at is not a valid date");

    const id = randomUUID();
    const inserted = await execute(
        `INSERT IGNORE INTO activity_events
       (id, workspace_id, actor_type, actor_id, on_behalf_of_user_id, entity_type, entity_id, action, payload_json, occurred_at, source, source_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id, input.workspace_id, input.actor_type, input.actor_id ?? null, input.on_behalf_of_user_id ?? null,
            input.entity.type, input.entity.id, input.action, payload, occurredAt, input.source, input.source_ref,
        ],
    );
    let eventId: string = id;
    const created = (inserted.affectedRows ?? 0) > 0;
    if (!created) {
        const existing = (await queryOne(
            `SELECT id FROM activity_events WHERE workspace_id = ? AND source = ? AND source_ref = ? LIMIT 1`,
            [input.workspace_id, input.source, input.source_ref],
        )) as { id: string } | null;
        if (!existing) throw new Error("activity event vanished during idempotent insert");
        eventId = existing.id;
    }
    // Always (re)attach: a replay after a crash between the two inserts completes the event. INSERT IGNORE keeps it idempotent.
    for (const ref of all.values()) {
        await execute(
            `INSERT IGNORE INTO activity_event_entities (event_id, workspace_id, entity_type, entity_id) VALUES (?, ?, ?, ?)`,
            [eventId, input.workspace_id, ref.type, ref.id],
        );
    }
    return { id: eventId, created };
}

export type ActivityEvent = {
    id: string;
    actor_type: ActorType;
    actor_id: string | null;
    on_behalf_of_user_id: string | null;
    entity_type: string;
    entity_id: string;
    action: string;
    payload: unknown;
    occurred_at: string;
    source: string;
};

/** The timeline of one object, newest first. `before` pages by occurred_at. */
export async function listActivityForEntity(
    _db: unknown,
    input: { workspace_id: string; entity: EntityRef; limit?: number; before?: Date | string; actions?: string[] },
    _log?: unknown,
): Promise<ActivityEvent[]> {
    if (!input.workspace_id) invalid("workspace_id is required");
    if (!isEntityType(input.entity?.type)) invalid("Unknown entity type");
    const params: (string | number | Date)[] = [input.workspace_id, input.entity.type, input.entity.id];
    let extra = "";
    if (input.before) {
        const before = new Date(input.before);
        if (Number.isNaN(before.getTime())) invalid("before is not a valid date");
        extra += " AND e.occurred_at < ?";
        params.push(before);
    }
    if (input.actions && input.actions.length > 0) {
        for (const a of input.actions) if (!(ACTIVITY_ACTIONS as readonly string[]).includes(a)) invalid(`Unknown activity action: ${a}`);
        extra += ` AND e.action IN (${input.actions.map(() => "?").join(",")})`;
        params.push(...input.actions);
    }
    params.push(Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200));
    const rows = (await query(
        `SELECT e.id, e.actor_type, e.actor_id, e.on_behalf_of_user_id, e.entity_type, e.entity_id, e.action, e.payload_json, e.occurred_at, e.source
       FROM activity_event_entities ee
       JOIN activity_events e ON e.id = ee.event_id AND e.workspace_id = ee.workspace_id
       WHERE ee.workspace_id = ? AND ee.entity_type = ? AND ee.entity_id = ?${extra}
       ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`,
        params,
    )) as any[];
    return rows.map(({ payload_json, ...rest }) => {
        let payload: unknown = null;
        if (payload_json) {
            try {
                payload = JSON.parse(payload_json);
            } catch {
                payload = null;
            }
        }
        return { ...rest, payload } as ActivityEvent;
    });
}

/** Short names for the service API described in the platform plan (record, listForEntity). */
export { recordActivity as record, listActivityForEntity as listForEntity };
