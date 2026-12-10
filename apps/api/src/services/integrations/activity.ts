/**
 * Integration events on the activity timeline (services/activity.service.ts, table activity_events).
 *
 * Actions are dotted (`integration.connected`, `integration.needs_reauth`, ...; the closed list is in packages/shared-constants).
 * Every event is idempotent through (workspace_id, source, source_ref): `source_ref` is `<connection id>:<action>:<connected_at ms>`,
 * so a retried sweep or a double click writes one event per connection per connect epoch, and a reconnect (which starts a new
 * epoch) can raise the same event again. The event never carries a token, a secret or the provider's raw error.
 *
 * Writing an event must never break the operation that caused it: failures are logged and swallowed.
 */
import type { ActivityAction } from "@plutomis/shared-constants";
import { recordActivity } from "../activity.service.js";
import { hasEntityResolver, registerEntityResolver, tableEntityResolver } from "../../lib/entity-resolvers.js";

export const ACTIVITY_SOURCE = "integrations_hub";

// An entity type is linkable only once it has a resolver. It is registered lazily, on the first event, so that merely importing the hub
// (server.ts does, flags off or not) leaves the resolver table untouched and a missing migration 225 cannot affect anything else.
function ensureResolver(): void {
    if (!hasEntityResolver("integration_connection")) registerEntityResolver("integration_connection", tableEntityResolver("integration_connections"));
}

export type IntegrationAction = Extract<ActivityAction, `integration.${string}`>;

export interface EventConnection {
    id: string;
    workspaceId: string;
    provider: string;
    externalAccountId: string;
    connectedAt: Date;
}

type Log = { warn?: (...a: any[]) => void } | undefined;

export async function emitIntegrationEvent(
    conn: EventConnection,
    action: IntegrationAction,
    opts: { actorUserId?: string | null; payload?: Record<string, unknown>; log?: Log; /** extra idempotency discriminator for an action that may legitimately repeat within one connect epoch (for example a daily degraded notice) */ refSuffix?: string } = {},
): Promise<void> {
    try {
        ensureResolver();
        await recordActivity(null, {
            workspace_id: conn.workspaceId,
            actor_type: opts.actorUserId ? "user" : "system",
            actor_id: opts.actorUserId ?? null,
            entity: { type: "integration_connection", id: conn.id },
            action,
            payload: { provider: conn.provider, external_account_id: conn.externalAccountId, ...(opts.payload ?? {}) },
            source: ACTIVITY_SOURCE,
            source_ref: `${conn.id}:${action}:${conn.connectedAt.getTime()}${opts.refSuffix ? `:${opts.refSuffix}` : ""}`.slice(0, 191),
        });
    } catch (err: any) {
        opts.log?.warn?.({ err: { message: String(err?.message ?? err).slice(0, 200), code: err?.code }, action, connectionId: conn.id }, "[integrations] could not record activity event");
    }
}
