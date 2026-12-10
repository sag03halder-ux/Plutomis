/**
 * Plutomis v2 — Shared Constants
 *
 * Direct TypeScript port of appwrite-functions/_shared/constants.js
 * This is the single source of truth for all domain constants.
 */

// ============================================================================
// LEAD STATUS
// ============================================================================

export const LEAD_STATUS = {
  // Active statuses
  PENDING: "pending",
  INITIALIZED: "initialized",
  VIEWING_PROFILE: "viewing_profile",

  // Connection statuses
  CONNECTION_SENT: "connection_sent",
  ACCEPTED: "accepted",
  DECLINED: "declined",

  // Follow-up statuses
  MESSAGED: "messaged",
  REPLIED: "replied",
  /** Post comment automation */
  COMMENTED: "commented",

  // Completed statuses
  COMPLETED: "completed",
  FAILED: "failed",
  WITHDRAWN: "withdrawn",
  ARCHIVED: "archived",
  PAUSED: "paused",

  // Legacy statuses (for backward compatibility)
  SENDING_CONNECTION: "sending_connection",
  SENDING_MESSAGE: "sending_message",
  REACTING_TO_POST: "reacting_to_post",
  ENDORSING_SKILL: "endorsing_skill",
  BOUNCED: "bounced",
  CANCELLED: "cancelled",
} as const;

export type LeadStatus = (typeof LEAD_STATUS)[keyof typeof LEAD_STATUS];

// ============================================================================
// LEAD STATUS PROGRESSION
// ============================================================================

export const LEAD_STATUS_PROGRESSION: Record<string, number> = {
  completed: 100,
  replied: 50,
  messaged: 40,
  sending_message: 38,
  accepted: 30,
  connection_sent: 20,
  sending_connection: 18,
  viewing_profile: 15,
  reacting_to_post: 12,
  endorsing_skill: 12,
  initialized: 10,
  pending: 5,
  declined: -10,
  failed: -20,
  withdrawn: -30,
  paused: -35,
  archived: -40,
  bounced: -50,
  cancelled: -60,
};

export function getStatusProgression(status: string): number {
  return LEAD_STATUS_PROGRESSION[status] ?? 0;
}

// ============================================================================
// PROCESS STEP
// ============================================================================

export const PROCESS_STEP = {
  PROFILE_VIEW: "profile_view",
  CONNECTION_REQUEST: "connection_request",
  WAIT_ACCEPTANCE: "wait_acceptance",
  ACCEPT_INVITATION: "accept_invitation",
  FOLLOW_UP_MESSAGE: "follow_up_message",
  REACT_TO_POST: "react_to_post",
  ENDORSE_SKILL: "endorse_skill",
  COMPLETED: "completed",
  SKIPPED: "skipped",
  FAILED: "failed",
} as const;

export type ProcessStep = (typeof PROCESS_STEP)[keyof typeof PROCESS_STEP];

// ============================================================================
// LEAD SHEET TYPES
// ============================================================================

export const LEAD_SHEET_TYPE = {
  LINKEDIN_SEARCH: "linkedin_search",
  SALES_NAVIGATOR: "sales_navigator",
  LINKEDIN_URL_SEARCH: "linkedin_url_search",
  EXISTING_CONNECTIONS: "existing_connections",
  INCOMING_INVITATIONS: "incoming_invitations",
  POST_ENGAGERS: "post_engagers",
  FEED_AUTOMATION: "feed_automation",
  CUSTOM_LIST: "custom_list",
  SCHEDULED_POST_CAMPAIGNS: "scheduled_post_campaigns",
  /** Daily ICP leads: new decision makers found every day by the daily leads job. Handled like a LinkedIn search sheet once a campaign uses it. */
  ICP_DAILY: "icp_daily",
} as const;

export type LeadSheetType =
  (typeof LEAD_SHEET_TYPE)[keyof typeof LEAD_SHEET_TYPE];

// ============================================================================
// LEAD SHEET MULTI-ACCOUNT SUPPORT
// ============================================================================

export const LEAD_SHEET_MULTI_ACCOUNT_SUPPORT: Record<string, boolean> = {
  [LEAD_SHEET_TYPE.LINKEDIN_SEARCH]: true,
  [LEAD_SHEET_TYPE.SALES_NAVIGATOR]: true,
  [LEAD_SHEET_TYPE.LINKEDIN_URL_SEARCH]: true,
  [LEAD_SHEET_TYPE.POST_ENGAGERS]: true,
  [LEAD_SHEET_TYPE.FEED_AUTOMATION]: true,
  [LEAD_SHEET_TYPE.CUSTOM_LIST]: true,
  [LEAD_SHEET_TYPE.EXISTING_CONNECTIONS]: false,
  [LEAD_SHEET_TYPE.INCOMING_INVITATIONS]: false,
  [LEAD_SHEET_TYPE.SCHEDULED_POST_CAMPAIGNS]: true,
  [LEAD_SHEET_TYPE.ICP_DAILY]: true,
};

export function supportsMultiAccount(sheetType: string): boolean {
  return LEAD_SHEET_MULTI_ACCOUNT_SUPPORT[sheetType] ?? false;
}

// ============================================================================
// FLOW CONFIGURATION
// ============================================================================

export const FLOW_CONFIG = {
  MAX_CONNECTION_RETRIES: 3,
  CONNECTION_RETRY_INTERVAL_HOURS: 1,
  DEFAULT_WITHDRAW_DELAY_DAYS: 7,
  DEFAULT_REACT_DELAY_DAYS: 1,
  DEFAULT_ENDORSE_DELAY_DAYS: 1,
  DEFAULT_FOLLOWUP_SEQUENCE: [
    { delay: 5, enabled: true },
    { delay: 3, enabled: true },
    { delay: 2, enabled: false },
  ],
  PROFILES_PER_CAMPAIGN_PER_RUN: 1,
  CONNECTIONS_PER_CAMPAIGN_PER_RUN: 1,
  FOLLOWS_PER_CAMPAIGN_PER_RUN: 5,
  REACTS_PER_ACCOUNT_PER_RUN: 1,
  ENDORSES_PER_ACCOUNT_PER_RUN: 1,
  CRON_INTERVAL_INIT: 10,
  CRON_INTERVAL_VIEW: 5,
  CRON_INTERVAL_CONNECT: 5,
  CRON_INTERVAL_ACCEPT: 5,
  CRON_INTERVAL_FOLLOWUP: 5,
  CRON_INTERVAL_REACT: 5,
  CRON_INTERVAL_ENDORSE: 5,
  CRON_INTERVAL_WITHDRAW: 360,
} as const;

// ============================================================================
// WEBHOOK EVENTS
// ============================================================================

export const WEBHOOK_EVENT = {
  NEW_RELATION: "new_relation",
  RELATION_DECLINED: "relation_declined",
  RELATION_WITHDRAWN: "relation_withdrawn",
  MESSAGE_RECEIVED: "message_received",
  CHAT_CLOSED: "chat_closed",
  NEW_POST: "new_post",
} as const;

export type WebhookEvent =
  (typeof WEBHOOK_EVENT)[keyof typeof WEBHOOK_EVENT];

// ============================================================================
// LINKEDIN ACTIONS
// ============================================================================

export const LINKEDIN_ACTION = {
  CONNECTION_REQUEST: "connection_request",
  CONNECTION_ACCEPT: "connection_accept",
  CONNECTION_DECLINE: "connection_decline",
  CONNECTION_WITHDRAW: "connection_withdraw",
  MESSAGE_SEND: "message_send",
  POST_REACT: "post_react",
  POST_COMMENT: "post_comment",
  POST_ENDORSE: "post_endorse",
  PROFILE_VIEW: "profile_view",
} as const;

export type LinkedInAction =
  (typeof LINKEDIN_ACTION)[keyof typeof LINKEDIN_ACTION];

// ============================================================================
// REACTION TYPES
// ============================================================================

export const REACTION_TYPE = {
  LIKE: "LIKE",
  CELEBRATE: "CELEBRATE",
  SUPPORT: "SUPPORT",
  LOVE: "LOVE",
  INSIGHTFUL: "INSIGHTFUL",
  CURIOUS: "CURIOUS",
} as const;

export type ReactionType =
  (typeof REACTION_TYPE)[keyof typeof REACTION_TYPE];

// ============================================================================
// ERROR CODES
// ============================================================================

export const ERROR_CODE = {
  ALREADY_CONNECTED: "already_connected",
  NOT_CONNECTED: "not_connected",
  CONNECTION_LIMIT_REACHED: "connection_limit_reached",
  INVITATION_NOT_FOUND: "invitation_not_found",
  NO_CHAT_ID: "no_chat_id",
  CHAT_NOT_FOUND: "chat_not_found",
  MESSAGE_FAILED: "message_failed",
  RATE_LIMITED: "rate_limited",
  SESSION_EXPIRED: "session_expired",
  ACCOUNT_LOCKED: "account_locked",
  LEAD_NOT_FOUND: "lead_not_found",
  LEAD_INVALID: "lead_invalid",
  CAMPAIGN_NOT_ACTIVE: "campaign_not_active",
  CAMPAIGN_LIMIT_REACHED: "campaign_limit_reached",
} as const;

export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];

// ============================================================================
// EMAIL CONSTANTS
// ============================================================================

export const EMAIL_PROVIDER = {
  SMTP: "smtp",
} as const;

export const EMAIL_ACCOUNT_STATUS = {
  ACTIVE: "active",
  INACTIVE: "inactive",
  ERROR: "error",
  DISCONNECTED: "disconnected",
} as const;

export const EMAIL_WARMUP_STATUS = {
  NOT_STARTED: "not_started",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  PAUSED: "paused",
} as const;

export const EMAIL_SEQUENCE_STATUS = {
  PENDING: "pending",
  SENT: "sent",
  DELIVERED: "delivered",
  OPENED: "opened",
  CLICKED: "clicked",
  REPLIED: "replied",
  BOUNCED: "bounced",
  FAILED: "failed",
  UNSUBSCRIBED: "unsubscribed",
} as const;

export const EMAIL_EVENT_TYPE = {
  SENT: "sent",
  DELIVERED: "delivered",
  OPENED: "opened",
  CLICKED: "clicked",
  REPLIED: "replied",
  BOUNCED: "bounced",
  FAILED: "failed",
  UNSUBSCRIBED: "unsubscribed",
} as const;

export const EMAIL_WARMUP_SCHEDULE = [
  { day: 1, limit: 2, openRate: 0 },
  { day: 2, limit: 3, openRate: 0 },
  { day: 3, limit: 5, openRate: 20 },
  { day: 4, limit: 7, openRate: 30 },
  { day: 5, limit: 10, openRate: 35 },
  { day: 6, limit: 12, openRate: 40 },
  { day: 7, limit: 15, openRate: 40 },
  { day: 8, limit: 18, openRate: 45 },
  { day: 9, limit: 20, openRate: 45 },
  { day: 10, limit: 25, openRate: 50 },
  { day: 11, limit: 30, openRate: 50 },
  { day: 12, limit: 35, openRate: 55 },
  { day: 13, limit: 40, openRate: 55 },
  { day: 14, limit: 50, openRate: 60 },
] as const;

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

export function getInitialStatus(sheetType: string): LeadStatus {
  switch (sheetType) {
    case LEAD_SHEET_TYPE.EXISTING_CONNECTIONS:
      return LEAD_STATUS.ACCEPTED;
    case LEAD_SHEET_TYPE.INCOMING_INVITATIONS:
    case LEAD_SHEET_TYPE.POST_ENGAGERS:
    case LEAD_SHEET_TYPE.FEED_AUTOMATION:
    case LEAD_SHEET_TYPE.LINKEDIN_SEARCH:
    case LEAD_SHEET_TYPE.SALES_NAVIGATOR:
    case LEAD_SHEET_TYPE.ICP_DAILY:
    case LEAD_SHEET_TYPE.CUSTOM_LIST:
    case LEAD_SHEET_TYPE.SCHEDULED_POST_CAMPAIGNS:
      return LEAD_STATUS.INITIALIZED;
    default:
      return LEAD_STATUS.PENDING;
  }
}

export function getInitialProcessStep(sheetType: string): ProcessStep {
  switch (sheetType) {
    case LEAD_SHEET_TYPE.EXISTING_CONNECTIONS:
      return PROCESS_STEP.FOLLOW_UP_MESSAGE;
    case LEAD_SHEET_TYPE.INCOMING_INVITATIONS:
      return PROCESS_STEP.ACCEPT_INVITATION;
    default:
      return PROCESS_STEP.PROFILE_VIEW;
  }
}

export function requiresConnectionCheck(sheetType: string): boolean {
  return (
    [
      LEAD_SHEET_TYPE.POST_ENGAGERS,
      LEAD_SHEET_TYPE.FEED_AUTOMATION,
      LEAD_SHEET_TYPE.CUSTOM_LIST,
    ] as readonly string[]
  ).includes(sheetType);
}

export function isOutbound(sheetType: string): boolean {
  return (
    [
      LEAD_SHEET_TYPE.LINKEDIN_SEARCH,
      LEAD_SHEET_TYPE.SALES_NAVIGATOR,
      LEAD_SHEET_TYPE.ICP_DAILY,
    ] as readonly string[]
  ).includes(sheetType);
}

export function isInbound(sheetType: string): boolean {
  return (
    [
      LEAD_SHEET_TYPE.EXISTING_CONNECTIONS,
      LEAD_SHEET_TYPE.INCOMING_INVITATIONS,
    ] as readonly string[]
  ).includes(sheetType);
}

export function isMixed(sheetType: string): boolean {
  return (
    [
      LEAD_SHEET_TYPE.POST_ENGAGERS,
      LEAD_SHEET_TYPE.FEED_AUTOMATION,
      LEAD_SHEET_TYPE.CUSTOM_LIST,
    ] as readonly string[]
  ).includes(sheetType);
}

export function calculateNextFollowUpDate(
  lastFollowUpDate: string | null,
  delayDays: number,
): string {
  const lastDate = lastFollowUpDate ? new Date(lastFollowUpDate) : new Date();
  const nextDate = new Date(lastDate);
  nextDate.setDate(nextDate.getDate() + delayDays);
  return nextDate.toISOString();
}

export function hasDelayPassed(baseDate: string | null, delayDays: number): boolean {
  if (!baseDate) return false;
  const base = new Date(baseDate);
  const now = new Date();
  const delayMs = delayDays * 24 * 60 * 60 * 1000;
  return now.getTime() - base.getTime() >= delayMs;
}

export function getWarmupScheduleDay(dayNumber: number) {
  const clamped = Math.max(1, Math.min(14, dayNumber));
  return EMAIL_WARMUP_SCHEDULE[clamped - 1];
}

export function getWarmupProgress(warmupStartedAt: string | null): number {
  if (!warmupStartedAt) return 0;
  const start = new Date(warmupStartedAt);
  const now = new Date();
  const daysPassed = Math.floor(
    (now.getTime() - start.getTime()) / (1000 * 60 * 60 * 24),
  );
  return Math.min(100, Math.round((daysPassed / 14) * 100));
}

export function getLeadSheetType(
  leadSheet: { type?: string; source_type?: string },
): string {
  return (
    leadSheet.type || leadSheet.source_type || LEAD_SHEET_TYPE.LINKEDIN_SEARCH
  );
}

// ============================================================================
// SHARED WORKSPACE LAYER (entity registry and reference grammar)
// ============================================================================

export * from "./entity-types.js";
export * from "./entity-refs.js";
export * from "./limits.js";
