/**
 * Plain TypeScript interfaces for MariaDB schema.
 *
 * Source of truth: database/plutomis-db.sql
 *
 * These are reference-only types — used for type annotations when querying.
 * All actual DB access is via raw parameterized SQL in db.ts.
 *
 * Convention: camelCase TypeScript property = snake_case DB column.
 * All JSON/TEXT columns store string-serialized values where applicable.
 */

// ---------------------------------------------------------------------------
// Helper types
// ---------------------------------------------------------------------------

type JsonColumn = string; // JSON columns are stored as string in mysql2

// ---------------------------------------------------------------------------
// 1. Users Table
// ---------------------------------------------------------------------------

export interface UsersRow {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  image_url: string | null;
  active_workspace_id: string | null;
  stripe_customer_id: string | null;
  subscription_status: string | null;
  subscription_plan: string | null;
  stripe_subscription_id: string | null;
  active_seats: number;
  subscription_expires: Date | null;
  subscription_cancel_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// 2. Workspaces Table
// ---------------------------------------------------------------------------

export interface WorkspacesRow {
  id: string;
  name: string;
  created_at: Date | null;
  updated_at: Date | null;
  description: string | null;
  owner_user_id: string;
  is_default: boolean | null;
  member_ids: JsonColumn; // JSON string
}

// ---------------------------------------------------------------------------
// 3. Campaigns Table
// ---------------------------------------------------------------------------

export interface CampaignsRow {
  id: string;
  workspace_id: string;
  lead_sheet_id: string | null;
  linkedin_account_id: string | null;
  name: string;
  status: string | null;
  follow_up_messages: JsonColumn; // JSON string
  message_template: string | null;
  working_hours: JsonColumn | null;
  schedule_timezone: string | null;
  enable_ai_conversation: boolean;
  created_at: Date | null;
  updated_at: Date | null;
  total_leads: number | null;
  linkedin_account_ids: JsonColumn; // JSON string
  source_type: string | null;
  import_status: string | null;
  import_progress: number | null;
  import_last_error: string | null;
  user_id: string | null;
  created_by: string | null;
  start_date: Date | null;
  end_date: Date | null;
  keywords: string | null;
  selected_filters: JsonColumn | null;
  flow_settings: JsonColumn | null;
  post_url: string | null;
  sales_nav_url: string | null;
  sales_nav_filters: JsonColumn | null;
  urls: string | null;
  enable_react_to_post: boolean | null;
  react_delay_days: number | null;
  react_delay_hours: number | null;
  enable_endorse_skill: boolean | null;
  endorse_delay_days: number | null;
  endorse_delay_hours: number | null;
  enable_withdraw_request: boolean | null;
  withdraw_delay_days: number | null;
  daily_limit: number | null;
  sent_count: number | null;
  accepted_count: number | null;
  messages_sent_count: number | null;
  profile_views_count: number | null;
  replies_received_count: number | null;
  inmails_sent_count: number | null;
  lead_sheet_type: string | null;
  ai_conversation_goal: string | null;
  ai_conversation_max_exchanges: number | null;
  ai_conversation_system_instructions: string | null;
  ai_conversation_sop_document_id: string | null;
  automation_json: JsonColumn | null;
  search_config_json: JsonColumn | null;
  import_status_json: JsonColumn | null;
  auto_reply_text: string | null;
  second_reply_text: string | null;
  second_reply_delay_days: number | null;
  enable_ai_comment_reply: boolean | null;
  ai_comment_prompt: string | null;
  ai_comment_sop_document_id: string | null;
  accept_incoming_requests: boolean | null;
  enable_connection_request: boolean | null;
  check_connection_first: boolean | null;
  enable_inmail: boolean | null;
  inmail_subject: string | null;
  inmail_body: string | null;
  inmail_message: string | null;
  enable_email: boolean | null;
  email_account_id: string | null;
  emails_sent_count: number | null;
  email_replies_count: number | null;
  connection_note_attachments: string | null;
  email_follow_up_messages: string | null;
  import_target_count: number | null;
  leads_at_start_of_import_job: number | null;
}

// ---------------------------------------------------------------------------
// 4. Lead Sheets Table
// ---------------------------------------------------------------------------

export interface LeadSheetsRow {
  id: string;
  workspace_id: string;
  campaign_id: string | null;
  name: string;
  type: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  linkedin_account_id: string | null;
  linkedin_account_ids: JsonColumn; // JSON string
  source_type: string | null;
  source_post_id: string | null;
  import_status: string | null;
  import_progress: number | null;
  import_target_count: number | null;
  import_last_error: string | null;
  lead_count: number | null;
  search_url: string | null;
  post_url: string | null;
  sales_nav_url: string | null;
  sales_nav_filters: JsonColumn | null;
  urls: string | null;
  keywords: string | null;
  selected_filters: JsonColumn | null;
  daily_metrics: JsonColumn | null;
  last_updated: Date | null;
  import_last_updated: Date | null;
  leads_at_start_of_import_job: number | null;
}

// ---------------------------------------------------------------------------
// 5. LinkedIn Accounts Table
// ---------------------------------------------------------------------------

export interface LinkedinAccountsRow {
  id: string;
  workspace_id: string;
  user_id: string;
  account_id: string;
  provider_id: string;
  account_name: string;
  status: string | null;
  weekly_connection_limit: number | null;
  weekly_message_limit: number | null;
  weekly_inmail_limit: number | null;
  daily_metrics: string | null;
  profile_url: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  location: string | null;
  daily_import_limit: number | null;
  leads_imported_today: number | null;
  last_import_date: Date | null;
  metrics_json: JsonColumn | null;
  settings_json: JsonColumn | null;
  limits_json: JsonColumn | null;
  linkedin_account_type: string | null;
  time_at_current_company: string | null;
  connection_min_delay: number | null;
  connection_max_delay: number | null;
  message_min_delay: number | null;
  message_max_delay: number | null;
  inmail_min_delay: number | null;
  inmail_max_delay: number | null;
  last_activity: Date | null;
  inmail_balance: number | null;
  last_inmail_check: Date | null;
  connections_count: number | null;
  is_premium: boolean | null;
  profile_picture_url: string | null;
  headline: string | null;
  occupation: string | null;
  current_company: string | null;
}

// ---------------------------------------------------------------------------
// 6. Leads Table
// ---------------------------------------------------------------------------

export interface LeadsRow {
  id: string;
  workspace_id: string;
  campaign_id: string | null;
  lead_sheet_id: string;
  profile_id: string;
  name: string;
  status: string | null;
  process_step: string | null;
  first_name: string | null;
  last_name: string | null;
  location: string | null;
  profile_url: string | null;
  chat_id: string | null;
  sent_follow_up_indexes: JsonColumn; // JSON string
  last_follow_up_date: Date | null;
  last_email_at: Date | null;
  email_reply_count: number;
  accepted_date: Date | null;
  response_date: Date | null;
  profile_picture_url: string | null;
  email: string | null;
  needs_ml_analysis: boolean | null;
  ml_analysis_queued_at: Date | null;
  win_probability: number | null;
  last_analysis_at: Date | null;
  scheduled_for: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
  invitation_id: string | null;
  invitation_shared_secret: string | null;
  member_urn: string | null;
  profile_viewed_date: Date | null;
  sent_date: Date | null;
  connection_status: string | null;
  skill_endorsed: boolean | null;
  inbox_type: string | null;
  inmail_sent_date: Date | null;
  inmail_message_id: string | null;
  notes: string | null;
  experience: JsonColumn | null;
  skills: JsonColumn | null;
  education: JsonColumn | null;
  industry: string | null;
  is_open_profile: boolean | null;
  time_at_current_company: string | null;
  shared_connections_count: number | null;
  headline: string | null;
  occupation: string | null;
  current_company: string | null;
  automation_completed: boolean | null;
  withdraw_after_days: number | null;
  has_connection_note: boolean | null;
  error_message: string | null;
  flow_execution_state: JsonColumn | null;
  conversation_state: string | null;
  workflow_id: string | null;
  workflow_run_id: string | null;
  last_node_executed: string | null;
  current_node_id: string | null;
  node_delay_until: string | null;
  post_reacted: boolean | null;
  second_reply_sent: boolean | null;
  comment_id: string | null;
  follow_up_log: string | null;
  email_follow_up_indexes: string | null;
  assigned_account_id: string | null;
  assigned_at: Date | null;
  reassigned_at: Date | null;
  reassigned_from_account_id: string | null;
  email_account_id: string | null;
  email_thread_id: string | null;
  priority_tier: string | null;
  last_engagement_at: Date | null;
  engagement_count: number | null;
  open_count: number | null;
  reply_count: number | null;
  analysis_status: string | null;
  analysis_error: string | null;
  ml_analysis_version: string | null;
  score_grade: string | null;
  phase_1_score: number | null;
}

// ---------------------------------------------------------------------------
// 7. Active Tokens Table
// ---------------------------------------------------------------------------

export interface ActiveTokensRow {
  id: string;
  linkedin_account_id: string | null;
  token: string | null;
  expires_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
  lead_id: string | null;
  token_type: string | null;
  payload: string | null;
  scheduled_for: Date | null;
  error: string | null;
}

// ---------------------------------------------------------------------------
// 8. Message Templates Table
// ---------------------------------------------------------------------------

export interface MessageTemplatesRow {
  id: string;
  workspace_id: string;
  name: string;
  type: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  subject: string | null;
  message: string | null;
  is_default: boolean | null;
  usage_count: number | null;
}

// ---------------------------------------------------------------------------
// 9. Campaign Daily Metrics Table
// ---------------------------------------------------------------------------

export interface CampaignDailyMetricsRow {
  id: string;
  campaign_id: string;
  workspace_id: string;
  date: Date | null;
  profile_views: number | null;
  invites_sent: number | null;
  accepted: number | null;
  messages_sent: number | null;
  replies: number | null;
  inmails: number | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 10. Feed Automation Settings Table
// ---------------------------------------------------------------------------

export interface FeedAutomationSettingsRow {
  id: string;
  workspace_id: string;
  keywords: string | null;
  is_active: boolean;
  created_at: Date | null;
  updated_at: Date | null;
  linkedin_account_id: string | null;
  min_likes: number | null;
  max_likes: number | null;
  min_comments: number | null;
  max_comments: number | null;
  daily_interaction_limit: number | null;
  interactions_today: number | null;
  last_run_date: Date | null;
  schedule_timezone: string | null;
  working_hours: string | null;
  ai_prompt: string | null;
  commented_posts: string | null;
  lead_sheet_id: string | null;
}

// ---------------------------------------------------------------------------
// 11. Scheduled Posts Table
// ---------------------------------------------------------------------------

export interface ScheduledPostsRow {
  id: string;
  workspace_id: string;
  linkedin_account_id: string;
  user_id: string;
  text: string;
  external_link: string | null;
  scheduled_time: Date | null;
  timezone: string | null;
  status: string | null;
  published_at: Date | null;
  unipile_post_id: string | null;
  error_message: string | null;
  attachments: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 12. Email Replies Table
// ---------------------------------------------------------------------------

export interface EmailRepliesRow {
  id: string;
  lead_id: string;
  subject: string | null;
  body: string | null;
  is_processed: boolean;
  received_at: Date | null;
  created_at: Date | null;
  workspace_id: string | null;
  email_account_id: string | null;
  enrollment_id: string | null;
  thread_id: string | null;
  message_id: string | null;
  from_address: string | null;
  to_address: string | null;
  snippet: string | null;
  body_text: string | null;
  body_html: string | null;
  is_read: boolean | null;
  is_outgoing: boolean | null;
}

// ---------------------------------------------------------------------------
// 13. Lead Profile Analysis
// ---------------------------------------------------------------------------

export interface LeadProfileAnalysisRow {
  id: string;
  lead_id: string;
  workspace_id: string;
  profile_hash: string;
  profile_snapshot: JsonColumn;
  analysis_data: JsonColumn;
  intent_level: string | null;
  optimal_message_angle: string | null;
  recommended_action_type: string | null;
  analyzed_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
  posts_data: JsonColumn | null;
  comments_data: JsonColumn | null;
  reactions_given: JsonColumn | null;
  profile_visitors: JsonColumn | null;
  about_text: string | null;
  profile_completeness: number | null;
  profile_source: string | null;
  profile_captured_at: Date | null;
  career_trajectory: JsonColumn | null;
  pain_points: JsonColumn | null;
  buying_signals: JsonColumn | null;
  personalization_hooks: JsonColumn | null;
  analysis_summary: string | null;
  intent_recommendation: string | null;
  recommended_timing: JsonColumn | null;
  sequence_suggestions: JsonColumn | null;
  analysis_tokens_used: number | null;
  model_version: string | null;
  data_freshness: string | null;
}

// ---------------------------------------------------------------------------
// 14. Lead Scores Table
// ---------------------------------------------------------------------------

export interface LeadScoresRow {
  id: string;
  workspace_id: string;
  lead_id: string;
  created_at: Date | null;
  updated_at: Date | null;
  profile_score: number | null;
  engagement_score: number | null;
  activity_score: number | null;
  intent_score: number | null;
  total_score: number | null;
  score_grade: string | null;
  last_scored_at: Date | null;
  ml_intent_level: string | null;
  primary_signal: string | null;
}

// ---------------------------------------------------------------------------
// 15. Pending AI Replies Table
// ---------------------------------------------------------------------------

export interface PendingAiRepliesRow {
  id: string;
  lead_id: string;
  campaign_id: string;
  chat_id: string;
  account_id: string;
  message: string;
  message_id: string | null;
  sender_name: string | null;
  sender_first_name: string | null;
  sender_occupation: string | null;
  sender_profile_url: string | null;
  sender_provider_id: string | null;
  timestamp: Date | null;
  status: string | null;
  created_at: Date | null;
  processed_at: string | null;
  error: string | null;
}

// ---------------------------------------------------------------------------
// 16. ML Processing Tracker
// ---------------------------------------------------------------------------

export interface MlProcessingTrackerRow {
  id: string;
  workspace_id: string;
  date: Date | null;
  leads_processed: number;
  daily_quota: number;
  created_at: Date | null;
  updated_at: Date | null;
  messages_analyzed: number | null;
  recommendations_generated: number | null;
  campaigns_analyzed_this_week: number | null;
  last_campaign_analyzed_at: Date | null;
}

// ---------------------------------------------------------------------------
// 17. ML Entity Tracker
// ---------------------------------------------------------------------------

export interface MlEntityTrackerRow {
  id: string;
  entity_type: string;
  entity_id: string;
  status: string | null;
  result: JsonColumn; // JSON string
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 18. User Profiles Table
// ---------------------------------------------------------------------------

export interface UserProfilesRow {
  id: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
  active_seats: number | null;
  price_per_seat: string | null;
  subscription_status: string | null;
  subscription_expires: Date | null;
  subscription_cancel_at: Date | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  timezone: string | null;
  language: string | null;
  ip_address: string | null;
  signup_location_detected_at: Date | null;
  payment_provider: "stripe" | "razorpay" | null;
  billing_currency: string;
  razorpay_customer_id: string | null;
  razorpay_subscription_id: string | null;
  razorpay_payment_method: string | null;
  razorpay_pending_subscription_id: string | null;
  razorpay_replaced_subscription_id: string | null;
  billing_name: string | null;
  billing_gstin: string | null;
  billing_state_code: string | null;
  billing_address: string | null;
  created_at: Date | null;
  role: string | null;
  parent_user_id: string | null;
  assigned_workspace_ids: JsonColumn; // JSON string
  invitation_status: string | null;
  invitation_token: string | null;
  invitation_sent_at: Date | null;
  invitation_expires_at: Date | null;
  auth_user_id: string | null;
  status: string | null;
}

// ---------------------------------------------------------------------------
// 19. Notifications Table
// ---------------------------------------------------------------------------

export interface NotificationsRow {
  id: string;
  user_id: string;
  workspace_id: string | null;
  type: string;
  title: string;
  body: string;
  data: JsonColumn; // JSON string
  read: boolean | null;
  read_at: Date | null;
  channel: string | null;
  priority: string | null;
  image_url: string | null;
  action_url: string | null;
  action_label: string | null;
  delivered: boolean | null;
  delivered_at: Date | null;
  expires_at: Date | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 20. User Notification Prefs Table
// ---------------------------------------------------------------------------

export interface UserNotificationPrefsRow {
  id: string;
  user_id: string;
  email_enabled: boolean | null;
  push_enabled: boolean | null;
  in_app_enabled: boolean | null;
  digest_mode: string | null;
  digest_frequency: string | null;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  timezone: string | null;
  notify_lead_accepted: boolean | null;
  notify_lead_replied: boolean | null;
  notify_lead_engaged: boolean | null;
  notify_campaign_complete: boolean | null;
  notify_campaign_daily: boolean | null;
  notify_system_alerts: boolean | null;
  notify_weekly_report: boolean | null;
  fcm_token: string | null;
  apns_token: string | null;
  push_token_updated_at: Date | null;
  updated_at: Date | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 21. Email Accounts Table
// ---------------------------------------------------------------------------

export interface EmailAccountsRow {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  provider: string;
  email_address: string;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean | null;
  smtp_user: string | null;
  smtp_pass_encrypted: string | null;
  imap_host: string | null;
  imap_port: number | null;
  imap_secure: boolean | null;
  daily_limit: number | null;
  warmup_enabled: boolean | null;
  warmup_status: string | null;
  warmup_started_at: Date | null;
  warmup_completed_at: Date | null;
  warmup_schedule: string | null;
  sent_today: number | null;
  last_sent_at: Date | null;
  status: string | null;
  last_sync_at: Date | null;
  error_message: string | null;
  settings_json: JsonColumn; // JSON string
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 22. Feed Training Posts Table
// ---------------------------------------------------------------------------

export interface FeedTrainingPostsRow {
  id: string;
  account_id: string;
  post_id: string | null;
  social_id: string | null;
  urn: string | null;
  author_name: string | null;
  author_id: string | null;
  profile_url: string | null;
  content: string | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  total_engagement: number | null;
  collected_at: Date | null;
  source: string | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 23. Brand Config Table
// ---------------------------------------------------------------------------

export interface BrandConfigRow {
  id: string;
  app_name: string | null;
  logo_id: string | null;
  favicon_id: string | null;
  primary_color: string | null;
  accent_color: string | null;
  auth_logo_id: string | null;
  auth_abstract_id: string | null;
  terms_url: string | null;
  privacy_url: string | null;
  custom_domain: string | null;
  from_email: string | null;
  from_name: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean | null;
  smtp_user: string | null;
  smtp_pass: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 24. SOP Chunks Table
// ---------------------------------------------------------------------------

export interface SopChunksRow {
  id: string;
  document_id: string;
  document_name: string;
  chunk_index: number;
  text: string;
  embedding: string;
  metadata: JsonColumn; // JSON string
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 25. Lead Score History Table
// ---------------------------------------------------------------------------

export interface LeadScoreHistoryRow {
  id: string;
  lead_id: string;
  workspace_id: string;
  previous_score: number | null;
  new_score: number | null;
  change_reason: string | null;
  scored_at: Date | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 26. Brand Configs Table
// ---------------------------------------------------------------------------

export interface BrandConfigsRow {
  id: string;
  workspace_id: string;
  app_name: string | null;
  logo_id: string | null;
  favicon_id: string | null;
  primary_color: string | null;
  accent_color: string | null;
  auth_logo_id: string | null;
  auth_abstract_id: string | null;
  terms_url: string | null;
  privacy_url: string | null;
  custom_domain: string | null;
  from_email: string | null;
  from_name: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean | null;
  smtp_user: string | null;
  smtp_pass: string | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 27. Email Campaigns Table
// ---------------------------------------------------------------------------

export interface EmailCampaignsRow {
  id: string;
  workspace_id: string;
  user_id: string;
  campaign_id: string;
  email_account_id: string;
  name: string;
  status: string | null;
  subject: string | null;
  body: string | null;
  template_id: string | null;
  delay_days: number | null;
  delay_hours: number | null;
  follow_up_1_enabled: boolean | null;
  follow_up_1_subject: string | null;
  follow_up_1_body: string | null;
  follow_up_1_delay_days: number | null;
  follow_up_2_enabled: boolean | null;
  follow_up_2_subject: string | null;
  follow_up_2_body: string | null;
  follow_up_2_delay_days: number | null;
  follow_up_messages: string | null;
  total_recipients: number | null;
  emails_sent: number | null;
  emails_delivered: number | null;
  emails_opened: number | null;
  emails_clicked: number | null;
  emails_replied: number | null;
  emails_bounced: number | null;
  emails_failed: number | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 28. Email Sequence Enrollments Table
// ---------------------------------------------------------------------------

export interface EmailSequenceEnrollmentsRow {
  id: string;
  workspace_id: string;
  lead_id: string;
  campaign_id: string;
  email_account_id: string;
  email_address: string;
  thread_id: string | null;
  sequence_step: number | null;
  status: string | null;
  scheduled_for: Date | null;
  sent_at: Date | null;
  delivered_at: Date | null;
  opened_at: Date | null;
  clicked_at: Date | null;
  replied_at: Date | null;
  bounced_at: Date | null;
  failed_at: Date | null;
  follow_up_1_sent_at: Date | null;
  follow_up_2_sent_at: Date | null;
  error_message: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 29. Email Events Table
// ---------------------------------------------------------------------------

export interface EmailEventsRow {
  id: string;
  workspace_id: string;
  email_account_id: string;
  lead_id: string | null;
  enrollment_id: string | null;
  message_id: string | null;
  event_type: string;
  timestamp: Date | null;
  metadata: string | null;
}

// ---------------------------------------------------------------------------
// 30. Email Templates Table
// ---------------------------------------------------------------------------

export interface EmailTemplatesRow {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  subject: string | null;
  body: string;
  is_default: boolean | null;
  usage_count: number | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 31. Email Blacklist Table
// ---------------------------------------------------------------------------

export interface EmailBlacklistRow {
  id: string;
  workspace_id: string;
  email_address: string;
  reason: string | null;
  added_by: string | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 32. Sequence Patterns Table
// ---------------------------------------------------------------------------

export interface SequencePatternsRow {
  id: string;
  workspace_id: string;
  pattern_name: string;
  pattern_type: string;
  trigger_conditions: JsonColumn;
  actions: JsonColumn;
  times_triggered: number | null;
  success_rate: number | null;
  avg_conversion_time: number | null;
  confidence_score: number | null;
  sample_size: number | null;
  last_analyzed_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 33. Lead Recommendations Table
// ---------------------------------------------------------------------------

export interface LeadRecommendationsRow {
  id: string;
  workspace_id: string;
  lead_id: string;
  campaign_id: string | null;
  recommendation_type: string;
  recommended_action: JsonColumn;
  confidence: number | null;
  reasoning: string | null;
  applied_at: Date | null;
  applied: boolean | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 34. Message Variations Table
// ---------------------------------------------------------------------------

export interface MessageVariationsRow {
  id: string;
  workspace_id: string;
  lead_id: string;
  campaign_id: string | null;
  message_type: string;
  message_content: string;
  prompt_version: string | null;
  llm_used: string;
  tokens_used: number | null;
  selected_for_use: boolean | null;
  used_in_sequence: boolean | null;
  sent_at: Date | null;
  opened_at: Date | null;
  replied_at: Date | null;
  conversion_event: string | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 35. Campaign Outcomes Table
// ---------------------------------------------------------------------------

export interface CampaignOutcomesRow {
  id: string;
  campaign_id: string;
  lead_id: string;
  sequence: JsonColumn;
  final_status: string | null;
  total_actions: number | null;
  time_to_convert: number | null;
  reply_rate: number | null;
  lead_profile_features: JsonColumn | null;
  timing_features: JsonColumn | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 36. Sequence Optimization Table
// ---------------------------------------------------------------------------

export interface SequenceOptimizationRow {
  id: string;
  campaign_id: string;
  auto_optimize: boolean | null;
  optimization_level: string | null;
  optimize_timing: boolean | null;
  optimize_sequence: boolean | null;
  optimize_content: boolean | null;
  min_confidence_threshold: number | null;
  max_changes_per_day: number | null;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 37. Intent Signals Table
// ---------------------------------------------------------------------------

export interface IntentSignalsRow {
  id: string;
  workspace_id: string;
  lead_id: string;
  campaign_id: string | null;
  signal_type: string;
  signal_strength: number | null;
  content_snippet: string | null;
  source: string | null;
  detected_at: Date | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 38. Key Phrases Table
// ---------------------------------------------------------------------------

export interface KeyPhrasesRow {
  id: string;
  workspace_id: string;
  message_id: string;
  lead_id: string | null;
  phrase: string;
  category: string;
  confidence: number | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 39. ML Dashboard Cache Table
// ---------------------------------------------------------------------------

export interface MlDashboardCacheRow {
  id: string;
  workspace_id: string;
  cache_type: string;
  data: string;
  generated_at: Date | null;
  expires_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
}


// ---------------------------------------------------------------------------
// 40. Newsletters Table
// ---------------------------------------------------------------------------

export interface NewslettersRow {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  description: string | null;
  target_campaign_ids: string | null;    // JSON string
  target_lead_tags: string | null;       // JSON string
  min_lead_score: number;
  sources: string;                       // JSON string
  content_keywords: string | null;       // JSON string
  content_blacklist: string | null;      // JSON string
  max_age_days: number;
  max_items_per_send: number;
  format_template: string | null;
  include_summary: number;               // 0 | 1
  include_cta: number;                   // 0 | 1
  cta_text: string | null;
  cta_url: string | null;
  schedule_type: string;
  schedule_day: string | null;
  schedule_time: string;
  timezone: string;
  status: string;
  last_sent_at: Date | null;
  total_sent: number;
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// 41. Newsletter Sources Table
// ---------------------------------------------------------------------------

export interface NewsletterSourcesRow {
  id: string;
  newsletter_id: string;
  source_type: string;
  source_config: string;                 // JSON string
  fetch_interval_hours: number;
  last_fetched_at: Date | null;
  last_item_count: number | null;
  status: string;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 42. Newsletter Content Table
// ---------------------------------------------------------------------------

export interface NewsletterContentRow {
  id: string;
  source_id: string | null;
  workspace_id: string;
  title: string;
  summary: string | null;
  url: string;
  image_url: string | null;
  source_name: string | null;
  author: string | null;
  published_at: Date | null;
  relevance_score: number;
  keyword_matches: string | null;        // JSON string
  status: string;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 43. Newsletter Issues Table
// ---------------------------------------------------------------------------

export interface NewsletterIssuesRow {
  id: string;
  newsletter_id: string;
  subject: string;
  content_html: string | null;
  content_text: string | null;
  content_items: string | null;           // JSON string
  total_recipients: number;
  sent_count: number;
  opened_count: number;
  clicked_count: number;
  scheduled_for: Date | null;
  sent_at: Date | null;
  status: string;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 44. Newsletter Metrics Table
// ---------------------------------------------------------------------------

export interface NewsletterMetricsRow {
  id: string;
  newsletter_id: string;
  issue_id: string;
  lead_id: string | null;
  email_address: string;
  sent_at: Date | null;
  opened_at: Date | null;
  clicked_at: Date | null;
  link_url: string | null;
  created_at: Date | null;
}

// ---------------------------------------------------------------------------
// 45. Trend Sources Table
// ---------------------------------------------------------------------------

export interface TrendSourcesRow {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  source_type: string;
  source_config: string;
  fetch_interval_hours: number;
  last_fetched_at: Date | null;
  last_error: string | null;
  last_item_count: number | null;
  min_trending_score: number;
  trend_age_limit_hours: number;
  enabled: number;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// 45b. Trend Monitors Table (Phase 9.5 — AI-aggregated trend monitoring)
// ---------------------------------------------------------------------------

export interface TrendMonitorsRow {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  /** JSON-serialized string[] of user-defined keywords */
  keywords: string;
  /** JSON-serialized string[] of enabled source_type values (e.g. ["hacker_news","reddit"]) */
  sources: string;
  /** Phase 9.5.2: JSON array of {url, name} for user-added custom RSS feeds */
  custom_rss_feeds: string | null;
  fetch_interval_hours: number;
  last_run_at: Date | null;
  last_run_items_analyzed: number | null;
  last_run_trends_persisted: number | null;
  last_error: string | null;
  min_signal_score: number;
  min_item_count: number;
  max_items_per_run: number;
  trend_age_limit_hours: number;
  enabled: number;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// 46. Trending Topics Table
// ---------------------------------------------------------------------------

export interface TrendingTopicsRow {
  id: string;
  workspace_id: string;
  /** Phase 9.5: monitor that produced this trend (NULL for legacy source-based rows) */
  monitor_id: string | null;
  source_id: string;
  topic_title: string;
  /** Phase 9.5: AI's human-readable trend label */
  ai_trend_name: string | null;
  topic_summary: string | null;
  /** Phase 9.5: AI-written 2-3 sentence summary */
  ai_summary: string | null;
  /** Phase 9.5: AI's reasoning on WHY this is trending */
  ai_why_trending: string | null;
  /** Phase 9.5: positive | negative | neutral */
  ai_sentiment: string | null;
  /** Phase 9.5: -1.000 to +1.000 */
  ai_sentiment_score: string | null;
  /** Phase 9.5: 0-100 — how strong is this trend */
  ai_signal_score: number | null;
  /** Phase 9.5: JSON-serialized { companies: string[], people: string[], products: string[] } */
  ai_entities: string | null;
  /** Phase 9.5: when the AI analyzer ran */
  ai_analyzed_at: Date | null;
  source_url: string | null;
  source_external_id: string | null;
  category: string | null;
  keywords: string | null;
  /** Phase 9.5: which of the monitor's keywords hit (JSON array) */
  matched_keywords: string | null;
  trending_score: number;
  search_volume: number | null;
  velocity: number | null;
  /** Phase 9.5: how many distinct sources matched (1 = single source, 2+ = cross-source) */
  cross_source_count: number;
  /** Phase 9.5: JSON array of { source_type, external_id, url } that were clustered into this trend */
  cluster_external_ids: string | null;
  first_seen_at: Date;
  peak_at: Date | null;
  expires_at: Date | null;
  status: string | null;
  created_at: Date;
}

// ---------------------------------------------------------------------------
// 47. Post Templates Table
// ---------------------------------------------------------------------------

export interface PostTemplatesRow {
  id: string;
  workspace_id: string;
  user_id: string | null;
  name: string;
  description: string | null;
  template_type: string;
  template_text: string;
  tone: string;
  max_length: number;
  include_hashtags: number;
  include_emoji: number;
  default_hashtags: string | null;
  use_count: number;
  avg_engagement: number;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// 48. Generated Posts Table
// ---------------------------------------------------------------------------

export interface GeneratedPostsRow {
  id: string;
  workspace_id: string;
  user_id: string;
  trend_id: string | null;
  template_id: string | null;
  linkedin_account_id: string | null;
  content: string;
  content_html: string | null;
  prompt_used: string | null;
  post_type: string | null;
  primary_topic: string | null;
  secondary_topics: string | null;
  model_used: string | null;
  generation_time_ms: number | null;
  status: string;
  scheduled_post_id: string | null;
  scheduled_for: Date | null;
  published_at: Date | null;
  rejection_reason: string | null;
  impressions: number;
  reactions: number;
  comments: number;
  shares: number;
  engagement_synced_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// 49. Post Generation History Table
// ---------------------------------------------------------------------------

export interface PostGenerationHistoryRow {
  id: string;
  workspace_id: string;
  generated_post_id: string | null;
  trend_id: string | null;
  template_id: string | null;
  action: string;
  previous_status: string | null;
  new_status: string | null;
  metadata: string | null;
  created_at: Date;
}
