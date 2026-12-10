/**
 * Plutomis v2 — Shared TypeScript Types & Interfaces
 *
 * This file defines the core type definitions and interfaces for the entire platform.
 * These types align with the Neon Postgres database schema and serve as the contract
 * between the Fastify API server, the Temporal workers, and the frontends.
 */

import { LeadStatus, ProcessStep, LeadSheetType } from "@plutomis/shared-constants";

// ============================================================================
// Core Database Entity Interfaces
// ============================================================================

export interface Workspace {
  id: string;
  name: string;
  ownerUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface User {
  id: string; // Clerk userId
  email: string;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  activeWorkspaceId: string | null;
  stripeCustomerId: string | null;
  subscriptionStatus: string | null;
  subscriptionPlan: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Campaign interface — matches the Fastify API JSON response (snake_case).
 * mysql2 returns snake_case column names from MySQL at runtime;
 * formatCampaignForLegacy also outputs snake_case. Do NOT use camelCase here.
 */
export interface Campaign {
  id: string;
  workspace_id?: string | null;
  name?: string | null;
  status?: string | null;
  // API can return null when no follow-up messages are configured
  follow_up_messages?: CampaignFollowUpMessage[] | null;
  created_at?: string | null;
  updated_at?: string | null;
  // Basic fields
  lead_sheet_id?: string | null;
  linkedin_account_id?: string | null;
  user_id?: string;
  created_by?: string;
  start_date?: string;
  keywords?: string;
  selected_filters?: Record<string, any>;
  flow_settings?: Record<string, any>;
  post_url?: string;
  sales_nav_url?: string;
  sales_nav_filters?: Record<string, any>;
  urls?: string;
  working_hours?: Record<string, any>;
  message_template?: string;
  schedule_timezone?: string;
  enable_ai_conversation?: boolean;
  // Automation flags
  enable_react_to_post?: boolean;
  react_delay_days?: number;
  react_delay_hours?: number;
  enable_endorse_skill?: boolean;
  endorse_delay_days?: number;
  endorse_delay_hours?: number;
  enable_withdraw_request?: boolean;
  withdraw_delay_days?: number;
  daily_limit?: number;
  // Lead counts
  total_leads?: number;
  sent_count?: number;
  accepted_count?: number;
  messages_sent_count?: number;
  profile_views_count?: number;
  replies_received_count?: number;
  source_type?: string;
  // Lead sheet
  lead_sheet_type?: string;
  // AI conversation
  ai_conversation_goal?: string;
  ai_conversation_max_exchanges?: number;
  ai_conversation_system_instructions?: string;
  ai_conversation_sop_document_id?: string;
  // Import
  import_status?: string;
  import_progress?: number;
  import_target_count?: number;
  import_last_error?: string;
  leads_at_start_of_import_job?: number;
  automation_json?: Record<string, any>;
  search_config_json?: Record<string, any>;
  import_status_json?: Record<string, any>;
  // Auto-reply
  auto_reply_text?: string;
  second_reply_text?: string;
  second_reply_delay_days?: number;
  enable_ai_comment_reply?: boolean;
  ai_comment_prompt?: string;
  ai_comment_sop_document_id?: string;
  // LinkedIn account
  linkedin_account_ids?: string | null;
  accept_incoming_requests?: boolean;
  enable_connection_request?: boolean;
  check_connection_first?: boolean;
  // InMail
  enable_inmail?: boolean;
  inmail_subject?: string;
  inmail_body?: string;
  inmail_message?: string;
  // Email
  enable_email?: boolean;
  email_account_id?: string;
  emails_sent_count?: number;
  email_replies_count?: number;
  connection_note_attachments?: string;
  email_follow_up_messages?: string;
  end_date?: string;
}

export interface CampaignFollowUpMessage {
  id: string;
  subject?: string;
  body: string;
  delayDays: number;
  stepNumber: number;
  isEnabled: boolean;
}

export interface LeadSheet {
  id: string;
  workspaceId: string;
  campaignId: string | null;
  name: string;
  type: LeadSheetType;
  status: string;
  config: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface LinkedinAccount {
  id: string;
  workspaceId: string;
  userId: string;
  unipileAccountId: string;
  linkedinEmail: string | null;
  status: "active" | "reauth_required" | "disconnected" | "pending";
  name: string | null;
  profileUrl: string | null;
  createdAt: string;
  updatedAt: string;
  connectionsCount?: number;
  location?: string;
  headline?: string;
  profilePictureUrl?: string;
  isPremium?: boolean;
}

export interface Lead {
  id: string;
  campaignId: string;
  leadSheetId: string | null;
  linkedinAccountId: string | null;
  status: LeadStatus;
  processStep: ProcessStep;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  title: string | null;
  company: string | null;
  location: string | null;
  linkedinUrl: string;
  profilePicture: string | null;
  email: string | null;
  phone: string | null;
  customFields: Record<string, any>;
  scheduledFor: string | null;
  lastActionAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActiveToken {
  id: string;
  linkedinAccountId: string;
  token: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageTemplate {
  id: string;
  workspaceId: string;
  name: string;
  content: string;
  type: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignDailyMetric {
  id: string;
  campaignId: string;
  date: string; // YYYY-MM-DD
  viewsCount: number;
  connectionsSent: number;
  connectionsAccepted: number;
  messagesSent: number;
  repliesReceived: number;
  createdAt: string;
}

export interface FeedAutomationSetting {
  id: string;
  workspaceId: string;
  keywords: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledPost {
  id: string;
  workspaceId: string;
  linkedinAccountId: string;
  content: string;
  mediaUrls: string[];
  scheduledAt: string;
  status: "pending" | "posted" | "failed";
  createdAt: string;
  updatedAt: string;
}

export interface EmailReply {
  id: string;
  leadId: string;
  subject: string | null;
  body: string;
  receivedAt: string;
  createdAt: string;
}

export interface LeadScore {
  id: string;
  leadId: string;
  score: number;
  reasons: string[];
  createdAt: string;
  updatedAt: string;
}

/** Per-workspace daily ML quota (Appwrite ml_processing_tracker parity). */
export interface MLProcessingTracker {
  id: string;
  workspaceId: string;
  date: string;
  leadsProcessed: number;
  dailyQuota: number;
  createdAt: string;
  updatedAt: string;
}

export interface MlEntityTracker {
  id: string;
  entityType: "lead_profile" | "campaign_copy" | "feed_post";
  entityId: string;
  status: "pending" | "processing" | "completed" | "failed";
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// API Requests & Responses
// ============================================================================

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: any;
  };
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface CreateCampaignRequest {
  name: string;
  status?: string;
  followUpMessages?: Omit<CampaignFollowUpMessage, "id">[];
  // Basic
  userId?: string;
  startDate?: string;
  keywords?: string;
  selectedFilters?: Record<string, any>;
  postUrl?: string;
  salesNavUrl?: string;
  salesNavFilters?: Record<string, any>;
  workingHours?: Record<string, any>;
  messageTemplate?: string;
  scheduleTimezone?: string;
  // Automation
  enableAiConversation?: boolean;
  enableReactToPost?: boolean;
  reactDelayDays?: number;
  reactDelayHours?: number;
  enableEndorseSkill?: boolean;
  endorseDelayDays?: number;
  endorseDelayHours?: number;
  enableWithdrawRequest?: boolean;
  withdrawDelayDays?: number;
  dailyLimit?: number;
  // AI conversation
  aiConversationGoal?: string;
  aiConversationMaxExchanges?: number;
  aiConversationSystemInstructions?: string;
  aiConversationSopDocumentId?: string;
  // Auto-reply
  autoReplyText?: string;
  secondReplyText?: string;
  secondReplyDelayDays?: number;
  enableAiCommentReply?: boolean;
  aiCommentPrompt?: string;
  aiCommentSopDocumentId?: string;
  // LinkedIn
  acceptIncomingRequests?: boolean;
  enableConnectionRequest?: boolean;
  checkConnectionFirst?: boolean;
  // InMail
  enableInmail?: boolean;
  inmailSubject?: string;
  inmailBody?: string;
  inmailMessage?: string;
  // Email
  enableEmail?: boolean;
  emailAccountId?: string;
}

export interface UpdateCampaignRequest {
  name?: string;
  isActive?: boolean;
  status?: string;
  followUpMessages?: CampaignFollowUpMessage[];
  // Basic
  lead_sheet_id?: string;
  userId?: string;
  startDate?: string;
  keywords?: string;
  selectedFilters?: Record<string, any>;
  flowSettings?: Record<string, any>;
  postUrl?: string;
  salesNavUrl?: string;
  salesNavFilters?: Record<string, any>;
  urls?: string;
  workingHours?: Record<string, any>;
  messageTemplate?: string;
  scheduleTimezone?: string;
  // Automation
  enableAiConversation?: boolean;
  enableReactToPost?: boolean;
  reactDelayDays?: number;
  reactDelayHours?: number;
  enableEndorseSkill?: boolean;
  endorseDelayDays?: number;
  endorseDelayHours?: number;
  enableWithdrawRequest?: boolean;
  withdrawDelayDays?: number;
  dailyLimit?: number;
  // Lead counts
  total_leads?: number;
  sent_count?: number;
  accepted_count?: number;
  messages_sent_count?: number;
  profile_views_count?: number;
  replies_received_count?: number;
  source_type?: string;
  // Lead sheet
  lead_sheet_type?: string;
  // AI conversation
  aiConversationGoal?: string;
  aiConversationMaxExchanges?: number;
  aiConversationSystemInstructions?: string;
  aiConversationSopDocumentId?: string;
  // Import
  import_status?: string;
  importProgress?: number;
  importTargetCount?: number;
  importLastError?: string;
  leadsAtStartOfImportJob?: number;
  automationJson?: Record<string, any>;
  searchConfigJson?: Record<string, any>;
  importStatusJson?: Record<string, any>;
  // Auto-reply
  autoReplyText?: string;
  secondReplyText?: string;
  secondReplyDelayDays?: number;
  enableAiCommentReply?: boolean;
  aiCommentPrompt?: string;
  aiCommentSopDocumentId?: string;
  // LinkedIn
  linkedinAccountIds?: string[];
  acceptIncomingRequests?: boolean;
  enableConnectionRequest?: boolean;
  checkConnectionFirst?: boolean;
  // InMail
  enableInmail?: boolean;
  inmailSubject?: string;
  inmailBody?: string;
  inmailMessage?: string;
  // Email
  enableEmail?: boolean;
  emailAccountId?: string;
  emailsSentCount?: number;
  emailRepliesCount?: number;
  connectionNoteAttachments?: string;
  emailFollowUpMessages?: string;
  endDate?: string;
}

export interface CreateLeadSheetRequest {
  name: string;
  campaignId?: string | null;
  type: LeadSheetType;
  config: Record<string, any>;
}

export interface LinkLinkedinAccountRequest {
  unipileAccountId: string;
  linkedinEmail?: string;
  name?: string;
  profileUrl?: string;
}
