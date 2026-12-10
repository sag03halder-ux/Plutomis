/**
 * Processor registry: what happens to a stored, verified delivery. A channel module registers its own processor for its provider
 * (`registerProcessor("meta", fn)`); a provider without one gets the default, which records `webhook.received` on the activity timeline
 * through services/activity.service.ts. A processor must be idempotent (the drain retries a failure, and may run a delivery twice after a
 * crash): the default is, through activity_events (workspace, source, source_ref).
 */
import { recordActivity } from "../activity.service.js";
import { registerEntityResolver, tableEntityResolver } from "../../lib/entity-resolvers.js";
import type { EndpointRow } from "./endpoints.service.js";
import type { InboxRow } from "./inbox.service.js";

// an event with no person yet is recorded on the endpoint it arrived at (the entity type exists for this, see shared-constants). Registered on
// first use, not at import: server.ts imports this module whatever the flags, and the table only exists once migration 226 is applied.
let resolverRegistered = false;
function ensureEndpointResolver(): void {
    if (resolverRegistered) return;
    registerEntityResolver("intake_endpoint", tableEntityResolver("webhook_intake_endpoints"));
    resolverRegistered = true;
}

export type ProcessorContext = {
    event: InboxRow;
    endpoint: EndpointRow;
    /** the body parsed as JSON, or null when it is not JSON */
    body: unknown;
    rawBody: Buffer;
    log?: { warn(o: unknown, m?: string): void; info(o: unknown, m?: string): void };
};

/** Return `{ skipped }` for a delivery that is valid but needs nothing done; throw to have it retried with back-off. */
export type ProcessorResult = void | { skipped: string };
export type WebhookProcessor = (ctx: ProcessorContext) => Promise<ProcessorResult>;

const processors = new Map<string, WebhookProcessor>();

export function registerProcessor(provider: string, fn: WebhookProcessor): void {
    processors.set(provider, fn);
}

export function unregisterProcessorForTests(provider: string): void {
    processors.delete(provider);
}

export function getProcessor(provider: string): WebhookProcessor {
    return processors.get(provider) ?? defaultProcessor;
}

export function parseBody(raw: Buffer | null): unknown {
    if (!raw || raw.length === 0) return null;
    try {
        return JSON.parse(raw.toString("utf8"));
    } catch {
        return null;
    }
}

/** A short, non-sensitive summary of the payload for the timeline (never the body itself: it can hold message text and personal data). */
function summarise(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    const b = body as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    if (typeof b.object === "string") out.object = b.object.slice(0, 40); // Meta: page, instagram, whatsapp_business_account
    if (Array.isArray(b.entry)) out.entries = b.entry.length;
    if (typeof b.for_user_id === "string") out.for_user_id = b.for_user_id.slice(0, 40); // X account activity
    return out;
}

export const defaultProcessor: WebhookProcessor = async ({ event, endpoint, body }) => {
    ensureEndpointResolver();
    await recordActivity(null, {
        workspace_id: endpoint.workspace_id,
        actor_type: "system",
        entity: { type: "intake_endpoint", id: endpoint.id },
        action: "webhook.received",
        payload: { provider: event.provider, dedupe_key: event.dedupe_key, body_bytes: event.body_bytes, ...summarise(body) },
        occurred_at: new Date(event.received_at),
        source: `webhook:${event.provider}`,
        // the inbox row id: one delivery, one event, however many times the drain retries
        source_ref: event.id,
    });
};
