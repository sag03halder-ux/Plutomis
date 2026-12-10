/**
 * Entity registry for the shared workspace layer (links, activity timeline, search, notifications, agent refs).
 *
 * One closed list of the kinds of object that can be linked, mentioned or shown on a timeline. The database
 * columns are plain strings so adding a type needs no migration, but every service validates against this list.
 * A type is only usable server-side once it has a workspace resolver registered (api-server
 * `lib/entity-resolvers.ts`); until then references to it are rejected.
 */

export const ENTITY_TYPES = [
  "person",
  "company",
  "deal",
  "lead",
  "lead_sheet",
  "campaign",
  "task",
  "doc",
  "canvas",
  "file",
  "conversation",
  "message",
  "email_thread",
  "email_message",
  "call",
  "post",
  // an inbound webhook subscription (migration 226): the entity a delivery with no person yet is recorded on
  "intake_endpoint",
  "proposal",
  "sop_document",
  "agent_conversation",
  "user",
  "integration_connection",
  "booking",
  "meeting_note",
  "email_account",
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

export function isEntityType(value: unknown): value is EntityType {
  return typeof value === "string" && (ENTITY_TYPES as readonly string[]).includes(value);
}

/** How one object relates to another in entity_links. */
export const ENTITY_LINK_KINDS = ["mention", "association", "property", "attachment"] as const;
export type EntityLinkKind = (typeof ENTITY_LINK_KINDS)[number];

/** Who or what caused an activity event or link. An agent always acts on behalf of a user. */
export const ACTOR_TYPES = ["user", "agent", "system", "contact"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Roles in workspace_members, highest first. Roles are recorded but not yet enforced by routes. */
export const WORKSPACE_ROLES = ["owner", "admin", "member", "viewer"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Integrations hub (migration 225): dotted names, one namespace per module. */
const INTEGRATION_ACTIVITY_ACTIONS = [
  "integration.connected",
  "integration.disconnected",
  "integration.revoked",
  "integration.needs_reauth",
  "integration.degraded",
] as const;

/** Closed vocabulary of activity_events.action, so timelines can group and filter by it. */
export const ACTIVITY_ACTIONS = [
  ...INTEGRATION_ACTIVITY_ACTIONS,
  "created",
  "updated",
  "property_changed",
  "status_changed",
  "note_added",
  "task_created",
  "task_done",
  "call_logged",
  "linkedin_connection_sent",
  "linkedin_connection_accepted",
  "linkedin_message_sent",
  "linkedin_message_received",
  "inmail_sent",
  "email_sent",
  "email_received",
  // inbound webhook intake (migration 226): the default processor's record of a verified delivery
  "webhook.received",
  "lead_added_to_campaign",
  "lead_replied",
  "merged",
  "suppressed",
  "agent_proposed",
  "agent_applied",
  "meeting_proposed",
  "meeting_booked",
  "meeting_rescheduled",
  "meeting_canceled",
  "meeting_completed",
  "meeting_no_show",
  "meeting_needs_attention",
  // consent ledger and cold-email compliance (migration 221)
  "consent.changed",
  "email.unsubscribed",
  "email.bounced",
  "email.complained",
  "contact.created",
  // first-party tracking (migration 222): written by services/tracking/ingest.service.ts, source "tracking"
  "visitor.identified",
  "form.submitted",
  "page.viewed",
] as const;

export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];
