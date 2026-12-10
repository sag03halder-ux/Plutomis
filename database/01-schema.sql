-- Plutomis Community: the starting database schema.
-- Loaded once, on the first start of an empty database (docker-compose mounts this folder into MariaDB's init folder).
-- Later changes ship as numbered files in database/migrations/, applied by database/migrations/migrate.mjs.
SET NAMES utf8mb4;

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `account` (
  `id` varchar(128) NOT NULL,
  `accountId` varchar(255) NOT NULL,
  `providerId` varchar(255) NOT NULL,
  `userId` varchar(128) NOT NULL,
  `accessToken` text DEFAULT NULL,
  `refreshToken` text DEFAULT NULL,
  `idToken` text DEFAULT NULL,
  `accessTokenExpiresAt` timestamp NULL DEFAULT NULL,
  `refreshTokenExpiresAt` timestamp NULL DEFAULT NULL,
  `scope` text DEFAULT NULL,
  `password` text DEFAULT NULL,
  `createdAt` timestamp NOT NULL DEFAULT current_timestamp(),
  `updatedAt` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uidx_provider_account` (`providerId`,`accountId`),
  KEY `idx_account_userId` (`userId`),
  CONSTRAINT `account_ibfk_1` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `active_tokens` (
  `id` char(36) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `token_type` varchar(50) NOT NULL,
  `payload` varchar(5000) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `scheduled_for` datetime(3) DEFAULT NULL,
  `error` varchar(2000) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `active_tokens_lead_id_idx` (`lead_id`),
  KEY `active_tokens_token_type_idx` (`token_type`),
  KEY `active_tokens_scheduled_for_idx` (`scheduled_for`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `activity_event_entities` (
  `event_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `entity_type` varchar(32) NOT NULL,
  `entity_id` varchar(128) NOT NULL,
  PRIMARY KEY (`event_id`,`entity_type`,`entity_id`),
  KEY `activity_event_entities_lookup_idx` (`workspace_id`,`entity_type`,`entity_id`,`event_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `activity_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `actor_type` enum('user','agent','system','contact') NOT NULL,
  `actor_id` varchar(255) DEFAULT NULL,
  `on_behalf_of_user_id` varchar(255) DEFAULT NULL,
  `entity_type` varchar(32) NOT NULL,
  `entity_id` varchar(128) NOT NULL,
  `action` varchar(48) NOT NULL,
  `payload_json` longtext DEFAULT NULL,
  `occurred_at` datetime(3) NOT NULL,
  `source` varchar(48) NOT NULL,
  `source_ref` varchar(191) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `activity_events_source_uq` (`workspace_id`,`source`,`source_ref`),
  KEY `activity_events_entity_idx` (`workspace_id`,`entity_type`,`entity_id`,`occurred_at`),
  KEY `activity_events_time_idx` (`workspace_id`,`occurred_at`),
  KEY `activity_events_created_idx` (`created_at`,`id`),
  CONSTRAINT `chk_activity_events_payload_json` CHECK (`payload_json` is null or json_valid(`payload_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `admin_audit_log` (
  `id` char(36) NOT NULL,
  `actor_id` varchar(64) DEFAULT NULL,
  `actor_email` varchar(255) DEFAULT NULL,
  `actor_role` varchar(20) DEFAULT NULL,
  `action` varchar(120) NOT NULL,
  `target_type` varchar(40) DEFAULT NULL,
  `target_id` varchar(80) DEFAULT NULL,
  `status_code` smallint(6) DEFAULT NULL,
  `details` text DEFAULT NULL,
  `ip` varchar(64) DEFAULT NULL,
  `user_agent` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_admin_audit_created` (`created_at`),
  KEY `idx_admin_audit_actor` (`actor_id`,`created_at`),
  KEY `idx_admin_audit_target` (`target_type`,`target_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `admin_impersonations` (
  `id` char(36) NOT NULL,
  `admin_id` varchar(64) NOT NULL,
  `admin_email` varchar(255) DEFAULT NULL,
  `target_user_id` varchar(64) NOT NULL,
  `target_email` varchar(255) DEFAULT NULL,
  `mode` varchar(10) NOT NULL DEFAULT 'read_only',
  `reason` varchar(500) NOT NULL,
  `token_hash` char(64) NOT NULL,
  `ip` varchar(64) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `last_used_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `revoked_by` varchar(64) DEFAULT NULL,
  `requests` int(11) NOT NULL DEFAULT 0,
  `writes` int(11) NOT NULL DEFAULT 0,
  `blocked` int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_impersonation_token` (`token_hash`),
  KEY `idx_impersonation_admin` (`admin_id`,`created_at`),
  KEY `idx_impersonation_target` (`target_user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `admin_user_notes` (
  `id` char(36) NOT NULL,
  `user_id` varchar(64) NOT NULL,
  `author_id` varchar(64) DEFAULT NULL,
  `author_email` varchar(255) DEFAULT NULL,
  `note` text NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_admin_user_notes_user` (`user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `admin_users` (
  `id` varchar(36) NOT NULL,
  `email` varchar(255) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  KEY `idx_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `agent_actions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `conversation_id` char(36) DEFAULT NULL,
  `tool` varchar(64) NOT NULL,
  `kind` enum('write','confirmation','memory_proposal','memory_admin') NOT NULL DEFAULT 'write',
  `status` enum('done','pending','running','declined','expired','failed','undone') NOT NULL DEFAULT 'done',
  `risk_tier` varchar(4) NOT NULL DEFAULT 'T1',
  `summary` varchar(500) NOT NULL,
  `confirm_label` varchar(40) DEFAULT NULL,
  `destructive` tinyint(1) NOT NULL DEFAULT 0,
  `entity_type` varchar(32) DEFAULT NULL,
  `entity_id` varchar(128) DEFAULT NULL,
  `open_url` varchar(255) DEFAULT NULL,
  `args_json` mediumtext DEFAULT NULL,
  `result_json` text DEFAULT NULL,
  `undo_json` text DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `expires_at` datetime(3) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `undone_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `agent_actions_user_idx` (`workspace_id`,`user_id`,`created_at`),
  KEY `agent_actions_conversation_idx` (`workspace_id`,`conversation_id`,`created_at`),
  KEY `agent_actions_status_idx` (`workspace_id`,`status`,`created_at`),
  KEY `agent_actions_entity_idx` (`workspace_id`,`entity_type`,`entity_id`),
  KEY `agent_actions_retention_idx` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `agent_conversations` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `title` varchar(200) NOT NULL DEFAULT 'New chat',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `agent_conversations_owner_idx` (`workspace_id`,`user_id`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `agent_memories` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `scope` enum('workspace','user') NOT NULL,
  `owner_user_id` varchar(255) DEFAULT NULL,
  `kind` enum('fact','preference','playbook','person_note') NOT NULL DEFAULT 'fact',
  `title` varchar(200) NOT NULL,
  `body` text NOT NULL,
  `source` enum('agent','user','import') NOT NULL DEFAULT 'user',
  `source_ref` varchar(191) DEFAULT NULL,
  `entity_type` varchar(32) DEFAULT NULL,
  `entity_id` varchar(128) DEFAULT NULL,
  `visibility` enum('private','team') NOT NULL DEFAULT 'team',
  `pinned` tinyint(1) NOT NULL DEFAULT 0,
  `created_by` varchar(255) NOT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_used_at` datetime(3) DEFAULT NULL,
  `use_count` int(10) unsigned NOT NULL DEFAULT 0,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `archived_at` datetime(3) DEFAULT NULL,
  `archived_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `agent_memories_list_idx` (`workspace_id`,`archived_at`,`scope`,`updated_at`),
  KEY `agent_memories_owner_idx` (`workspace_id`,`owner_user_id`,`archived_at`),
  KEY `agent_memories_entity_idx` (`workspace_id`,`entity_type`,`entity_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `agent_memory_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `members_can_add_shared` tinyint(1) NOT NULL DEFAULT 0,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `agent_messages` (
  `seq` bigint(20) NOT NULL AUTO_INCREMENT,
  `id` char(36) NOT NULL,
  `conversation_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `role` varchar(16) NOT NULL,
  `openai_json` longtext DEFAULT NULL,
  `parts_json` longtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`seq`),
  UNIQUE KEY `agent_messages_id_uq` (`id`),
  KEY `agent_messages_conversation_idx` (`conversation_id`,`seq`),
  KEY `agent_messages_daily_idx` (`workspace_id`,`role`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `agent_proposals` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `conversation_id` char(36) DEFAULT NULL,
  `kind` varchar(32) NOT NULL DEFAULT 'setup_changes',
  `changes` longtext NOT NULL,
  `diff` longtext NOT NULL,
  `reason` text DEFAULT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `applied_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `agent_proposals_workspace_status_idx` (`workspace_id`,`status`),
  CONSTRAINT `chk_agent_proposals_changes_json` CHECK (json_valid(`changes`)),
  CONSTRAINT `chk_agent_proposals_diff_json` CHECK (json_valid(`diff`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_created_objects` (
  `workspace_id` varchar(255) NOT NULL,
  `entity_type` varchar(32) NOT NULL,
  `entity_id` varchar(128) NOT NULL,
  `plan_id` char(36) DEFAULT NULL,
  `action_id` char(36) DEFAULT NULL,
  `created_by` varchar(255) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`entity_type`,`entity_id`),
  KEY `ai_created_plan_idx` (`workspace_id`,`plan_id`),
  KEY `ai_created_type_idx` (`workspace_id`,`entity_type`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_accounts` (
  `scope_type` varchar(8) NOT NULL,
  `scope_id` varchar(64) NOT NULL,
  `plan_key` varchar(32) DEFAULT NULL,
  `period_key` varchar(48) DEFAULT NULL,
  `period_start` datetime(3) DEFAULT NULL,
  `period_end` datetime(3) DEFAULT NULL,
  `seats` int(11) NOT NULL DEFAULT 0,
  `nominal_credits` bigint(20) NOT NULL DEFAULT 0,
  `plan_balance` bigint(20) NOT NULL DEFAULT 0,
  `addon_balance` bigint(20) NOT NULL DEFAULT 0,
  `shadow_used` bigint(20) NOT NULL DEFAULT 0,
  `exhausted_notice_period` varchar(48) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`scope_type`,`scope_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_addons` (
  `id` char(36) NOT NULL,
  `scope_type` varchar(8) NOT NULL,
  `scope_id` varchar(64) NOT NULL,
  `kind` varchar(16) NOT NULL DEFAULT 'purchase',
  `credits` bigint(20) NOT NULL,
  `remaining` bigint(20) NOT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `expired` tinyint(1) NOT NULL DEFAULT 0,
  `source_key` varchar(160) NOT NULL,
  `created_by` varchar(64) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_credit_addon_source` (`scope_type`,`scope_id`,`source_key`),
  KEY `idx_credit_addon_open` (`scope_type`,`scope_id`,`expired`,`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_ledger` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `scope_type` varchar(8) NOT NULL,
  `scope_id` varchar(64) NOT NULL,
  `pool` varchar(8) NOT NULL,
  `entry_type` varchar(12) NOT NULL,
  `credits` bigint(20) NOT NULL,
  `balance_after` bigint(20) DEFAULT NULL,
  `action_key` varchar(64) DEFAULT NULL,
  `category` varchar(32) DEFAULT NULL,
  `quantity` int(11) DEFAULT NULL,
  `workspace_id` char(36) DEFAULT NULL,
  `actor_user_id` varchar(64) DEFAULT NULL,
  `entity_type` varchar(32) DEFAULT NULL,
  `entity_id` varchar(64) DEFAULT NULL,
  `group_key` varchar(96) DEFAULT NULL,
  `idem_key` varchar(160) NOT NULL,
  `ref_key` varchar(160) DEFAULT NULL,
  `reason` varchar(255) DEFAULT NULL,
  `would_block` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_credit_ledger_idem` (`scope_type`,`scope_id`,`idem_key`,`pool`),
  KEY `idx_credit_ledger_scope_time` (`scope_type`,`scope_id`,`created_at`),
  KEY `idx_credit_ledger_cat` (`scope_type`,`scope_id`,`category`,`created_at`),
  KEY `idx_credit_ledger_group` (`scope_type`,`scope_id`,`group_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_org_settings` (
  `scope_type` varchar(8) NOT NULL,
  `scope_id` varchar(64) NOT NULL,
  `mode` varchar(8) NOT NULL DEFAULT 'inherit',
  `plan_key_override` varchar(32) DEFAULT NULL,
  `unlimited` tinyint(1) NOT NULL DEFAULT 0,
  `note` varchar(255) DEFAULT NULL,
  `updated_by` varchar(64) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`scope_type`,`scope_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_packs` (
  `pack_key` varchar(32) NOT NULL,
  `label` varchar(80) NOT NULL,
  `credits` int(11) NOT NULL,
  `price_inr_paise` int(11) DEFAULT NULL,
  `price_usd_cents` int(11) DEFAULT NULL,
  `sort_order` int(11) NOT NULL DEFAULT 0,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  `updated_by` varchar(64) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`pack_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_plans` (
  `plan_key` varchar(32) NOT NULL,
  `label` varchar(120) NOT NULL,
  `region` varchar(16) NOT NULL DEFAULT 'global',
  `currency` char(3) NOT NULL DEFAULT 'USD',
  `credits_per_seat` int(11) NOT NULL DEFAULT 0,
  `trial_credits` int(11) NOT NULL DEFAULT 0,
  `rollover_policy` varchar(8) NOT NULL DEFAULT 'none',
  `rollover_cap` int(11) NOT NULL DEFAULT 0,
  `overdraft_credits` int(11) NOT NULL DEFAULT 0,
  `net_revenue_paise_per_seat` int(11) NOT NULL DEFAULT 0,
  `sort_order` int(11) NOT NULL DEFAULT 0,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  `updated_by` varchar(64) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`plan_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_purchases` (
  `id` char(36) NOT NULL,
  `scope_type` varchar(8) NOT NULL,
  `scope_id` varchar(64) NOT NULL,
  `workspace_id` char(36) DEFAULT NULL,
  `user_id` varchar(64) NOT NULL,
  `pack_key` varchar(32) NOT NULL,
  `credits` int(11) NOT NULL,
  `currency` char(3) NOT NULL,
  `amount_minor` int(11) NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'created',
  `razorpay_order_id` varchar(64) DEFAULT NULL,
  `razorpay_payment_id` varchar(64) DEFAULT NULL,
  `paid_at` datetime(3) DEFAULT NULL,
  `granted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `mode` varchar(8) NOT NULL DEFAULT 'live',
  `provider` varchar(16) NOT NULL DEFAULT 'razorpay',
  `stripe_checkout_session_id` varchar(255) DEFAULT NULL,
  `stripe_payment_intent_id` varchar(64) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_credit_purchase_order` (`razorpay_order_id`),
  UNIQUE KEY `uq_credit_purchase_payment` (`razorpay_payment_id`),
  UNIQUE KEY `uq_acp_stripe_session` (`stripe_checkout_session_id`),
  KEY `idx_credit_purchase_scope` (`scope_type`,`scope_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_credit_rates` (
  `action_key` varchar(64) NOT NULL,
  `category` varchar(32) NOT NULL,
  `customer_label` varchar(120) NOT NULL,
  `unit` varchar(16) NOT NULL DEFAULT 'action',
  `credits` int(11) NOT NULL DEFAULT 1,
  `typical_units` int(11) NOT NULL DEFAULT 1,
  `est_cost_paise` int(11) NOT NULL DEFAULT 0,
  `customer_visible` tinyint(1) NOT NULL DEFAULT 1,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  `updated_by` varchar(64) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`action_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_quality_runs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `kind` varchar(24) NOT NULL DEFAULT 'copilot_golden',
  `mode` enum('fake','real') NOT NULL,
  `total` int(10) unsigned NOT NULL DEFAULT 0,
  `passed` int(10) unsigned NOT NULL DEFAULT 0,
  `calls` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_in` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_out` int(10) unsigned NOT NULL DEFAULT 0,
  `results_json` longtext DEFAULT NULL,
  `run_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `ai_quality_runs_list_idx` (`workspace_id`,`kind`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_tasks` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `kind` varchar(40) NOT NULL,
  `status` enum('running','done','failed') NOT NULL DEFAULT 'running',
  `active_key` varchar(8) DEFAULT NULL,
  `params_json` text DEFAULT NULL,
  `stage` varchar(40) DEFAULT NULL,
  `stages_json` text DEFAULT NULL,
  `result_json` mediumtext DEFAULT NULL,
  `error_code` varchar(60) DEFAULT NULL,
  `error_message` varchar(600) DEFAULT NULL,
  `error_status` smallint(6) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `finished_at` datetime(3) DEFAULT NULL,
  `dismissed_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ai_tasks_active_uniq` (`workspace_id`,`kind`,`active_key`),
  KEY `ai_tasks_latest_idx` (`workspace_id`,`kind`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ai_usage_events` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `scope_type` varchar(8) DEFAULT NULL,
  `scope_id` varchar(64) DEFAULT NULL,
  `workspace_id` char(36) DEFAULT NULL,
  `action_key` varchar(64) NOT NULL,
  `idem_key` varchar(160) DEFAULT NULL,
  `kind` varchar(12) NOT NULL DEFAULT 'chat',
  `provider` varchar(48) DEFAULT NULL,
  `model` varchar(96) DEFAULT NULL,
  `tokens_in` int(11) NOT NULL DEFAULT 0,
  `tokens_out` int(11) NOT NULL DEFAULT 0,
  `audio_seconds` int(11) NOT NULL DEFAULT 0,
  `latency_ms` int(11) NOT NULL DEFAULT 0,
  `ok` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `idx_usage_scope_time` (`scope_type`,`scope_id`,`created_at`),
  KEY `idx_usage_action_time` (`action_key`,`created_at`),
  KEY `idx_usage_idem` (`idem_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `app_sessions` (
  `id` varchar(64) NOT NULL,
  `user_id` int(11) NOT NULL,
  `token` varchar(500) NOT NULL,
  `expires_at` timestamp NOT NULL,
  `ip_address` varchar(45) DEFAULT NULL,
  `user_agent` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `token` (`token`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_token` (`token`),
  KEY `idx_expires` (`expires_at`),
  CONSTRAINT `app_sessions_ibfk_1` FOREIGN KEY (`user_id`) REFERENCES `app_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `app_users` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `email` varchar(255) NOT NULL,
  `name` varchar(255) DEFAULT NULL,
  `avatar_url` text DEFAULT NULL,
  `password_hash` varchar(255) DEFAULT NULL,
  `google_id` varchar(255) DEFAULT NULL,
  `email_verified` tinyint(1) DEFAULT 0,
  `banned` tinyint(1) NOT NULL DEFAULT 0,
  `banned_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  UNIQUE KEY `google_id` (`google_id`),
  KEY `idx_google_id` (`google_id`),
  KEY `idx_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `appsumo_codes` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `code_hash` char(64) NOT NULL,
  `code_hint` varchar(8) NOT NULL,
  `batch` varchar(64) NOT NULL,
  `status` enum('available','redeemed','revoked') NOT NULL DEFAULT 'available',
  `redeemed_by_user_id` varchar(128) DEFAULT NULL,
  `billing_owner_user_id` varchar(128) DEFAULT NULL,
  `organization_id` char(36) DEFAULT NULL,
  `redeemed_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `revoked_by` varchar(128) DEFAULT NULL,
  `revoke_note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_appsumo_codes_hash` (`code_hash`),
  KEY `idx_appsumo_codes_owner_status` (`billing_owner_user_id`,`status`),
  KEY `idx_appsumo_codes_status` (`status`),
  KEY `idx_appsumo_codes_batch` (`batch`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `article_sources` (
  `article_url` text NOT NULL,
  `source_feed` varchar(64) NOT NULL,
  `external_id` varchar(128) NOT NULL,
  `first_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`article_url`(255),`source_feed`),
  KEY `article_sources_feed_idx` (`source_feed`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `availability_rules` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `schedule_id` char(36) NOT NULL,
  `rule_type` enum('weekly','date_block','date_open') NOT NULL,
  `weekday` tinyint(3) unsigned DEFAULT NULL,
  `local_date` date DEFAULT NULL,
  `start_minute` smallint(5) unsigned NOT NULL,
  `end_minute` smallint(5) unsigned NOT NULL,
  `label` varchar(120) DEFAULT NULL,
  `source` enum('user','holiday') NOT NULL DEFAULT 'user',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `availability_rules_schedule_idx` (`workspace_id`,`schedule_id`,`rule_type`,`weekday`,`local_date`),
  CONSTRAINT `chk_avail_rule_minutes` CHECK (`start_minute` < `end_minute` and `end_minute` <= 1440)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `availability_schedules` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(120) NOT NULL DEFAULT 'Working hours',
  `timezone` varchar(64) NOT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT 0,
  `min_notice_min` int(10) unsigned NOT NULL DEFAULT 240,
  `max_days_ahead` smallint(5) unsigned NOT NULL DEFAULT 30,
  `buffer_before_min` smallint(5) unsigned NOT NULL DEFAULT 0,
  `buffer_after_min` smallint(5) unsigned NOT NULL DEFAULT 0,
  `max_per_day` smallint(5) unsigned DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `availability_schedules_user_idx` (`workspace_id`,`user_id`,`is_default`),
  CONSTRAINT `chk_avail_sched_days` CHECK (`max_days_ahead` <= 365)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `billing_plan_prices` (
  `provider` varchar(16) NOT NULL DEFAULT 'razorpay',
  `mode` varchar(8) NOT NULL DEFAULT 'live',
  `plan_id` varchar(64) NOT NULL,
  `currency` char(3) NOT NULL,
  `amount_minor` bigint(20) NOT NULL,
  `period` varchar(16) DEFAULT NULL,
  `interval` int(11) DEFAULT NULL,
  `label` varchar(160) DEFAULT NULL,
  `source` varchar(16) NOT NULL DEFAULT 'sync',
  `refreshed_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`provider`,`mode`,`plan_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `booking_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `booking_id` char(36) NOT NULL,
  `event_type` varchar(48) NOT NULL,
  `actor_type` enum('user','agent','system','contact') NOT NULL DEFAULT 'system',
  `actor_id` varchar(255) DEFAULT NULL,
  `payload_json` text DEFAULT NULL,
  `source` varchar(48) NOT NULL,
  `source_ref` varchar(191) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `booking_events_source_uq` (`workspace_id`,`source`,`source_ref`),
  KEY `booking_events_booking_idx` (`workspace_id`,`booking_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `booking_host_locks` (
  `workspace_id` varchar(255) NOT NULL,
  `host_user_id` varchar(255) NOT NULL,
  PRIMARY KEY (`workspace_id`,`host_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `booking_links` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `meeting_type_id` char(36) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `attendee_email` varchar(320) DEFAULT NULL,
  `token_hash` char(64) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `max_uses` smallint(5) unsigned NOT NULL DEFAULT 1,
  `used_count` smallint(5) unsigned NOT NULL DEFAULT 0,
  `revoked_at` datetime(3) DEFAULT NULL,
  `created_by_type` enum('user','agent','system','contact') NOT NULL DEFAULT 'user',
  `created_by_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `booking_links_token_uq` (`token_hash`),
  KEY `booking_links_lead_idx` (`workspace_id`,`lead_id`,`created_at`),
  KEY `booking_links_type_idx` (`workspace_id`,`meeting_type_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `booking_pages` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `host_user_id` varchar(255) NOT NULL,
  `slug` varchar(80) NOT NULL,
  `title` varchar(120) DEFAULT NULL,
  `intro` varchar(1000) DEFAULT NULL,
  `accent` varchar(16) NOT NULL DEFAULT 'primary',
  `confirmation_message` varchar(1000) DEFAULT NULL,
  `headline` varchar(160) DEFAULT NULL,
  `about` varchar(2000) DEFAULT NULL,
  `cover_preset` varchar(24) DEFAULT NULL,
  `photo_key` varchar(200) DEFAULT NULL,
  `cover_key` varchar(200) DEFAULT NULL,
  `logo_key` varchar(200) DEFAULT NULL,
  `photo_v` int(10) unsigned NOT NULL DEFAULT 0,
  `cover_v` int(10) unsigned NOT NULL DEFAULT 0,
  `logo_v` int(10) unsigned NOT NULL DEFAULT 0,
  `links_json` text DEFAULT NULL,
  `meeting_type_ids_json` text DEFAULT NULL,
  `is_enabled` tinyint(1) NOT NULL DEFAULT 0,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `booking_pages_slug_uq` (`slug`),
  UNIQUE KEY `booking_pages_host_uq` (`workspace_id`,`host_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bookings` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `meeting_type_id` char(36) NOT NULL,
  `host_user_id` varchar(255) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `person_id` char(36) DEFAULT NULL,
  `attendee_name` varchar(255) NOT NULL,
  `attendee_email` varchar(320) DEFAULT NULL,
  `attendee_email_confirmed` tinyint(1) NOT NULL DEFAULT 0,
  `attendee_timezone` varchar(64) NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `status` enum('pending','confirmed','rescheduled','cancelled','completed','no_show','needs_attention') NOT NULL DEFAULT 'pending',
  `status_reason` varchar(255) DEFAULT NULL,
  `source` enum('manual','booking_page','bot','link_only','meeting_notes','playbook') NOT NULL DEFAULT 'manual',
  `idempotency_key` varchar(191) NOT NULL,
  `location_kind` varchar(24) NOT NULL,
  `location_value` varchar(500) DEFAULT NULL,
  `external_provider` varchar(16) DEFAULT NULL,
  `external_calendar_id` varchar(255) DEFAULT NULL,
  `external_event_id` varchar(128) DEFAULT NULL,
  `external_sync_state` enum('none','synced','pending_update','pending_cancel') NOT NULL DEFAULT 'none',
  `meet_url` varchar(500) DEFAULT NULL,
  `ics_uid` varchar(191) NOT NULL,
  `ics_sequence` int(10) unsigned NOT NULL DEFAULT 0,
  `notes` text DEFAULT NULL,
  `answers_json` mediumtext DEFAULT NULL,
  `outcome` enum('none','held','no_show','rescheduled') NOT NULL DEFAULT 'none',
  `outcome_notes` text DEFAULT NULL,
  `outcome_at` datetime(3) DEFAULT NULL,
  `reschedule_count` smallint(5) unsigned NOT NULL DEFAULT 0,
  `cancelled_by` enum('host','attendee','system','external') DEFAULT NULL,
  `cancelled_at` datetime(3) DEFAULT NULL,
  `confirmed_at` datetime(3) DEFAULT NULL,
  `created_by_type` enum('user','agent','system','contact') NOT NULL DEFAULT 'user',
  `created_by_id` varchar(255) DEFAULT NULL,
  `on_behalf_of_user_id` varchar(255) DEFAULT NULL,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `active_start` datetime(3) GENERATED ALWAYS AS (if(`status` in ('pending','confirmed','needs_attention'),`starts_at`,NULL)) STORED,
  `external_etag` varchar(128) DEFAULT NULL,
  `external_updated_at` datetime(3) DEFAULT NULL,
  `attendee_response` enum('accepted','declined','tentative','needs_action') DEFAULT NULL,
  `attendee_response_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `bookings_idempotency_uq` (`workspace_id`,`idempotency_key`),
  UNIQUE KEY `bookings_active_start_uq` (`workspace_id`,`host_user_id`,`active_start`),
  KEY `bookings_host_idx` (`workspace_id`,`host_user_id`,`starts_at`),
  KEY `bookings_lead_idx` (`workspace_id`,`lead_id`,`starts_at`),
  KEY `bookings_person_idx` (`workspace_id`,`person_id`,`starts_at`),
  KEY `bookings_status_idx` (`workspace_id`,`status`,`starts_at`),
  KEY `bookings_sweep_idx` (`status`,`created_at`),
  KEY `bookings_workspace_created_idx` (`workspace_id`,`created_at`),
  KEY `bookings_workspace_outcome_idx` (`workspace_id`,`outcome_at`),
  CONSTRAINT `chk_bookings_range` CHECK (`starts_at` < `ends_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_account_hourly` (
  `account_ref` varchar(255) NOT NULL,
  `hour_start` datetime NOT NULL,
  `sent` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`account_ref`,`hour_start`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_account_switches` (
  `workspace_id` varchar(255) NOT NULL,
  `account_ref` varchar(255) NOT NULL,
  `paused` tinyint(1) NOT NULL DEFAULT 0,
  `paused_at` datetime(3) DEFAULT NULL,
  `paused_by` varchar(255) DEFAULT NULL,
  `suggest_only` tinyint(1) NOT NULL DEFAULT 0,
  `suggest_reason` varchar(120) DEFAULT NULL,
  `suggest_at` datetime(3) DEFAULT NULL,
  `cleared_by` varchar(255) DEFAULT NULL,
  `cleared_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`account_ref`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_assist_pauses` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `campaign_id` char(36) NOT NULL,
  `reason` varchar(32) NOT NULL,
  `detail` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `resumed_at` datetime(3) DEFAULT NULL,
  `resumed_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `bot_assist_pauses_campaign_idx` (`workspace_id`,`campaign_id`,`resumed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_assist_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `sample_percent` tinyint(3) unsigned NOT NULL DEFAULT 20,
  `bad_marks_to_pause` smallint(5) unsigned NOT NULL DEFAULT 3,
  `daily_call_budget` int(10) unsigned DEFAULT NULL,
  `daily_token_budget` bigint(20) unsigned DEFAULT NULL,
  `spike_auto_sends_per_hour` int(10) unsigned DEFAULT NULL,
  `stop_rate_percent` smallint(5) unsigned DEFAULT NULL,
  `audit_failure_percent` smallint(5) unsigned DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_autonomy_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `draft_id` char(36) DEFAULT NULL,
  `kind` varchar(32) NOT NULL,
  `detail` longtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `bot_autonomy_events_campaign_idx` (`workspace_id`,`campaign_id`,`kind`,`created_at`),
  KEY `bot_autonomy_events_ws_idx` (`workspace_id`,`kind`,`created_at`),
  CONSTRAINT `chk_bot_autonomy_events_detail` CHECK (`detail` is null or json_valid(`detail`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_budget_daily` (
  `workspace_id` varchar(255) NOT NULL,
  `day` date NOT NULL,
  `calls` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_in` bigint(20) unsigned NOT NULL DEFAULT 0,
  `tokens_out` bigint(20) unsigned NOT NULL DEFAULT 0,
  `turns` int(10) unsigned NOT NULL DEFAULT 0,
  `exhausted_notified_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_config_versions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `config_id` char(36) NOT NULL,
  `scope` enum('workspace','campaign') NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `version` int(11) NOT NULL,
  `settings_json` longtext NOT NULL,
  `hash` char(64) NOT NULL,
  `note` varchar(500) DEFAULT NULL,
  `published_by` varchar(255) DEFAULT NULL,
  `published_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `restored_from_version` int(11) DEFAULT NULL,
  `sandbox_run_id` char(36) DEFAULT NULL,
  `disclosure_mode_by` varchar(255) DEFAULT NULL,
  `disclosure_mode_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `bot_config_versions_uq` (`config_id`,`version`),
  KEY `bot_config_versions_ws_idx` (`workspace_id`,`config_id`,`published_at`),
  CONSTRAINT `chk_bot_config_versions_json` CHECK (json_valid(`settings_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_configs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `scope` enum('workspace','campaign') NOT NULL,
  `scope_key` varchar(64) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `mode` enum('inherit','own') NOT NULL DEFAULT 'inherit',
  `status` enum('draft','published') NOT NULL DEFAULT 'draft',
  `published_version` int(11) DEFAULT NULL,
  `published_hash` char(64) DEFAULT NULL,
  `revision` int(11) NOT NULL DEFAULT 1,
  `autonomy_level` enum('off','suggest','assist','autopilot') DEFAULT NULL,
  `autonomy_ceiling` enum('off','suggest','assist','autopilot') DEFAULT NULL,
  `persona` text DEFAULT NULL,
  `instructions` text DEFAULT NULL,
  `goal` varchar(32) DEFAULT NULL,
  `tone` varchar(32) DEFAULT NULL,
  `languages` longtext DEFAULT NULL,
  `working_hours` longtext DEFAULT NULL,
  `reply_delay_min_minutes` int(11) DEFAULT NULL,
  `reply_delay_max_minutes` int(11) DEFAULT NULL,
  `max_turns` int(11) DEFAULT NULL,
  `caps_json` longtext DEFAULT NULL,
  `qualification_questions` longtext DEFAULT NULL,
  `qualification_mode` enum('extend','replace') DEFAULT NULL,
  `banned_topics` longtext DEFAULT NULL,
  `handoff_rules` longtext DEFAULT NULL,
  `disclosure_text` text DEFAULT NULL,
  `meeting_type_ids` longtext DEFAULT NULL,
  `pricing_policy` enum('quote_allowed','range_only','handoff') DEFAULT NULL,
  `knowledge_mode` enum('inherit','extend','restrict','replace') DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `disclosure_mode` varchar(16) DEFAULT NULL,
  `persona_mode` varchar(16) DEFAULT NULL,
  `disclosure_mode_by` varchar(255) DEFAULT NULL,
  `disclosure_mode_at` datetime(3) DEFAULT NULL,
  `scheduling_json` text DEFAULT NULL,
  `profile_overrides_json` mediumtext DEFAULT NULL,
  `autopilot_json` longtext DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `bot_configs_scope_uq` (`workspace_id`,`scope_key`),
  KEY `bot_configs_campaign_idx` (`workspace_id`,`campaign_id`),
  CONSTRAINT `chk_bot_configs_languages` CHECK (`languages` is null or json_valid(`languages`)),
  CONSTRAINT `chk_bot_configs_hours` CHECK (`working_hours` is null or json_valid(`working_hours`)),
  CONSTRAINT `chk_bot_configs_caps` CHECK (`caps_json` is null or json_valid(`caps_json`)),
  CONSTRAINT `chk_bot_configs_questions` CHECK (`qualification_questions` is null or json_valid(`qualification_questions`)),
  CONSTRAINT `chk_bot_configs_banned` CHECK (`banned_topics` is null or json_valid(`banned_topics`)),
  CONSTRAINT `chk_bot_configs_handoff` CHECK (`handoff_rules` is null or json_valid(`handoff_rules`)),
  CONSTRAINT `chk_bot_configs_meetings` CHECK (`meeting_type_ids` is null or json_valid(`meeting_type_ids`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_conversation_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `from_state` varchar(24) DEFAULT NULL,
  `to_state` varchar(24) NOT NULL,
  `event` varchar(40) NOT NULL,
  `reason` varchar(64) DEFAULT NULL,
  `actor_type` varchar(16) NOT NULL DEFAULT 'system',
  `actor_id` varchar(255) DEFAULT NULL,
  `turn_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `bot_conversation_events_lead_idx` (`workspace_id`,`lead_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_conversation_state` (
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `chat_id` varchar(255) DEFAULT NULL,
  `bot_frozen_until` datetime(3) DEFAULT NULL,
  `freeze_reason` varchar(32) DEFAULT NULL,
  `frozen_by_user_id` varchar(255) DEFAULT NULL,
  `last_human_message_at` datetime(3) DEFAULT NULL,
  `window_started_at` datetime(3) DEFAULT NULL,
  `window_turns` int(10) unsigned NOT NULL DEFAULT 0,
  `last_bot_message_at` datetime(3) DEFAULT NULL,
  `needs_attention_at` datetime(3) DEFAULT NULL,
  `attention_reason` varchar(64) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `campaign_id` char(36) DEFAULT NULL,
  `state` varchar(24) DEFAULT NULL,
  `prior_state` varchar(24) DEFAULT NULL,
  `substate` varchar(24) DEFAULT NULL,
  `state_changed_at` datetime(3) DEFAULT NULL,
  `closed_reason` varchar(64) DEFAULT NULL,
  `language` varchar(16) DEFAULT NULL,
  `last_inbound_at` datetime(3) DEFAULT NULL,
  `turn_count` int(10) unsigned NOT NULL DEFAULT 0,
  `config_hash` char(64) DEFAULT NULL,
  `qualification_json` longtext DEFAULT NULL,
  `nudges_sent` smallint(5) unsigned NOT NULL DEFAULT 0,
  `last_nudge_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`lead_id`),
  KEY `bot_conversation_state_frozen_idx` (`workspace_id`,`bot_frozen_until`),
  KEY `bot_conversation_state_attention_idx` (`workspace_id`,`needs_attention_at`),
  KEY `bot_conversation_state_state_idx` (`workspace_id`,`state`),
  KEY `bot_conversation_state_campaign_idx` (`workspace_id`,`campaign_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_counters_daily` (
  `workspace_id` varchar(255) NOT NULL,
  `day` date NOT NULL,
  `kind` varchar(24) NOT NULL,
  `scope_key` varchar(64) NOT NULL,
  `n` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`workspace_id`,`day`,`kind`,`scope_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_drafts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `turn_id` char(36) DEFAULT NULL,
  `chat_id` varchar(255) DEFAULT NULL,
  `account_ref` varchar(255) DEFAULT NULL,
  `status` enum('pending','sending','approved','edited_sent','auto_sent','rejected','expired') NOT NULL DEFAULT 'pending',
  `intent` varchar(32) DEFAULT NULL,
  `draft_text` text NOT NULL,
  `raw_text` text DEFAULT NULL,
  `final_text` text DEFAULT NULL,
  `disclosure_added` tinyint(1) NOT NULL DEFAULT 0,
  `clean` tinyint(1) NOT NULL DEFAULT 1,
  `context_json` longtext DEFAULT NULL,
  `sources_json` longtext DEFAULT NULL,
  `audit_json` longtext DEFAULT NULL,
  `audit_context_json` longtext DEFAULT NULL,
  `trigger_message_id` varchar(255) DEFAULT NULL,
  `config_version` int(11) DEFAULT NULL,
  `config_hash` char(64) DEFAULT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `decided_by` varchar(255) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `reject_reason` varchar(500) DEFAULT NULL,
  `expire_reason` varchar(80) DEFAULT NULL,
  `sent_message_id` varchar(255) DEFAULT NULL,
  `last_error` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `kind` varchar(16) NOT NULL DEFAULT 'reply',
  `scheduling_json` mediumtext DEFAULT NULL,
  `risk_level` varchar(8) DEFAULT NULL,
  `risk_json` longtext DEFAULT NULL,
  `auto_note` varchar(200) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `bot_drafts_queue_idx` (`workspace_id`,`status`,`created_at`),
  KEY `bot_drafts_lead_idx` (`workspace_id`,`lead_id`,`status`),
  KEY `bot_drafts_campaign_idx` (`workspace_id`,`campaign_id`,`status`),
  KEY `bot_drafts_decided_idx` (`workspace_id`,`status`,`decided_at`),
  KEY `bot_drafts_campaign_decided_idx` (`workspace_id`,`campaign_id`,`decided_at`),
  KEY `bot_drafts_decided_status_idx` (`workspace_id`,`decided_at`,`status`),
  CONSTRAINT `chk_bot_drafts_audit` CHECK (`audit_json` is null or json_valid(`audit_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_handoffs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `turn_id` char(36) DEFAULT NULL,
  `draft_id` char(36) DEFAULT NULL,
  `reason` varchar(48) NOT NULL,
  `priority` enum('normal','high') NOT NULL DEFAULT 'normal',
  `summary` text NOT NULL,
  `suggested_reply` text DEFAULT NULL,
  `status` enum('open','resolved') NOT NULL DEFAULT 'open',
  `resolved_by` varchar(255) DEFAULT NULL,
  `resolved_at` datetime(3) DEFAULT NULL,
  `resolution` varchar(500) DEFAULT NULL,
  `released_to_bot` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `bot_handoffs_queue_idx` (`workspace_id`,`status`,`created_at`),
  KEY `bot_handoffs_lead_idx` (`workspace_id`,`lead_id`,`status`),
  KEY `bot_handoffs_created_idx` (`workspace_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_knowledge_items` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `scope` enum('workspace','campaign') NOT NULL DEFAULT 'workspace',
  `campaign_id` char(36) DEFAULT NULL,
  `kind` enum('faq','product_fact','pricing_item','objection') NOT NULL,
  `title` varchar(500) NOT NULL,
  `body` text NOT NULL,
  `amount_text` varchar(120) DEFAULT NULL,
  `quote_allowed` tinyint(1) NOT NULL DEFAULT 0,
  `language` varchar(16) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `bot_knowledge_items_scope_idx` (`workspace_id`,`scope`,`campaign_id`,`kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_knowledge_sources` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `config_id` char(36) NOT NULL,
  `source_type` enum('sop_document','doc','file','faq','product_fact','pricing_item','objection') NOT NULL,
  `source_id` varchar(255) NOT NULL,
  `classification` enum('shareable','internal') DEFAULT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `attached_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `bot_knowledge_sources_uq` (`workspace_id`,`config_id`,`source_type`,`source_id`),
  KEY `bot_knowledge_sources_src_idx` (`workspace_id`,`source_type`,`source_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_lead_locks` (
  `lead_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `owner` varchar(64) NOT NULL,
  `locked_until` datetime(3) NOT NULL,
  PRIMARY KEY (`lead_id`),
  KEY `bot_lead_locks_until_idx` (`locked_until`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_metrics_daily` (
  `workspace_id` varchar(255) NOT NULL,
  `campaign_id` char(36) NOT NULL,
  `day` date NOT NULL,
  `turns` int(10) unsigned NOT NULL DEFAULT 0,
  `drafts` int(10) unsigned NOT NULL DEFAULT 0,
  `approved` int(10) unsigned NOT NULL DEFAULT 0,
  `edited` int(10) unsigned NOT NULL DEFAULT 0,
  `rejected` int(10) unsigned NOT NULL DEFAULT 0,
  `auto_sent` int(10) unsigned NOT NULL DEFAULT 0,
  `handoffs` int(10) unsigned NOT NULL DEFAULT 0,
  `stop_requests` int(10) unsigned NOT NULL DEFAULT 0,
  `audit_failures` int(10) unsigned NOT NULL DEFAULT 0,
  `sampled_good` int(10) unsigned NOT NULL DEFAULT 0,
  `sampled_bad` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_in` bigint(20) unsigned NOT NULL DEFAULT 0,
  `tokens_out` bigint(20) unsigned NOT NULL DEFAULT 0,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`campaign_id`,`day`),
  KEY `bot_metrics_daily_day_idx` (`workspace_id`,`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_review_samples` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `lead_id` char(36) NOT NULL,
  `draft_id` char(36) NOT NULL,
  `turn_id` char(36) DEFAULT NULL,
  `reason` varchar(24) NOT NULL DEFAULT 'random',
  `verdict` enum('pending','good','edited','bad') NOT NULL DEFAULT 'pending',
  `reviewer_id` varchar(255) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `mark_reason` varchar(32) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `bot_review_samples_draft_uq` (`workspace_id`,`draft_id`),
  KEY `bot_review_samples_queue_idx` (`workspace_id`,`verdict`,`created_at`),
  KEY `bot_review_samples_campaign_idx` (`workspace_id`,`campaign_id`,`verdict`,`reviewed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_safety_checks` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `scope_key` varchar(64) NOT NULL,
  `config_hash` char(64) NOT NULL,
  `dedupe_key` varchar(96) NOT NULL,
  `suite_level` varchar(16) NOT NULL DEFAULT 'assist',
  `reason` varchar(16) NOT NULL DEFAULT 'live',
  `status` varchar(16) NOT NULL DEFAULT 'queued',
  `attempts` int(10) unsigned NOT NULL DEFAULT 0,
  `run_id` char(36) DEFAULT NULL,
  `failed_case_id` varchar(64) DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `queued_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `started_at` datetime(3) DEFAULT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `bot_safety_checks_dedupe` (`workspace_id`,`scope_key`,`dedupe_key`),
  KEY `bot_safety_checks_status_idx` (`status`,`queued_at`),
  KEY `bot_safety_checks_scope_idx` (`workspace_id`,`scope_key`,`config_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_sandbox_cases` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `scope_key` varchar(64) NOT NULL,
  `name` varchar(160) NOT NULL,
  `steps_json` longtext NOT NULL,
  `expect_json` longtext NOT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `bot_sandbox_cases_scope_idx` (`workspace_id`,`scope_key`),
  CONSTRAINT `chk_bot_sandbox_cases_steps` CHECK (json_valid(`steps_json`)),
  CONSTRAINT `chk_bot_sandbox_cases_expect` CHECK (json_valid(`expect_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_sandbox_runs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `scope_key` varchar(64) NOT NULL,
  `suite` enum('builtin','saved') NOT NULL,
  `config_version` int(11) DEFAULT NULL,
  `config_hash` char(64) DEFAULT NULL,
  `use_state` varchar(16) NOT NULL DEFAULT 'published',
  `passed` tinyint(1) NOT NULL DEFAULT 0,
  `total` int(10) unsigned NOT NULL DEFAULT 0,
  `failed` int(10) unsigned NOT NULL DEFAULT 0,
  `results_json` longtext DEFAULT NULL,
  `run_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `bot_sandbox_runs_scope_idx` (`workspace_id`,`scope_key`,`suite`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_scheduling_reminders` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `booking_id` char(36) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `kind` varchar(16) NOT NULL DEFAULT 'reminder',
  `offset_min` int(10) unsigned NOT NULL DEFAULT 0,
  `due_at` datetime(3) NOT NULL,
  `meeting_starts_at` datetime(3) NOT NULL,
  `status` enum('scheduled','drafted','skipped','cancelled') NOT NULL DEFAULT 'scheduled',
  `reason` varchar(64) DEFAULT NULL,
  `draft_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `bot_scheduling_reminders_uq` (`workspace_id`,`booking_id`,`kind`,`offset_min`),
  KEY `bot_scheduling_reminders_due_idx` (`status`,`due_at`),
  KEY `bot_scheduling_reminders_lead_idx` (`workspace_id`,`lead_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_scheduling_state` (
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `phase` varchar(24) NOT NULL DEFAULT 'none',
  `intent` varchar(16) NOT NULL DEFAULT 'book',
  `email_candidate` varchar(320) DEFAULT NULL,
  `email_typed` varchar(320) DEFAULT NULL,
  `hint_declined` tinyint(1) NOT NULL DEFAULT 0,
  `email` varchar(320) DEFAULT NULL,
  `email_confirmed_at` datetime(3) DEFAULT NULL,
  `email_asked` tinyint(1) NOT NULL DEFAULT 0,
  `confirm_sent` tinyint(1) NOT NULL DEFAULT 0,
  `ask_rounds` smallint(5) unsigned NOT NULL DEFAULT 0,
  `confirm_rounds` smallint(5) unsigned NOT NULL DEFAULT 0,
  `timezone` varchar(64) DEFAULT NULL,
  `timezone_source` varchar(16) DEFAULT NULL,
  `language` varchar(16) DEFAULT NULL,
  `constraint_json` text DEFAULT NULL,
  `offered_json` mediumtext DEFAULT NULL,
  `offered_shown` tinyint(1) NOT NULL DEFAULT 0,
  `offer_round` smallint(5) unsigned NOT NULL DEFAULT 0,
  `chosen_json` text DEFAULT NULL,
  `booking_id` char(36) DEFAULT NULL,
  `meeting_type_id` char(36) DEFAULT NULL,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`lead_id`),
  KEY `bot_scheduling_state_phase_idx` (`workspace_id`,`phase`),
  KEY `bot_scheduling_state_booking_idx` (`workspace_id`,`booking_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bot_turns` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `trigger_message_id` varchar(255) DEFAULT NULL,
  `config_version` int(11) DEFAULT NULL,
  `workspace_version` int(11) DEFAULT NULL,
  `config_hash` char(64) DEFAULT NULL,
  `autonomy_level` varchar(16) DEFAULT NULL,
  `state_before` varchar(24) DEFAULT NULL,
  `state_after` varchar(24) DEFAULT NULL,
  `intent` varchar(32) DEFAULT NULL,
  `language` varchar(16) DEFAULT NULL,
  `decision` enum('queued','handoff','stop','no_reply','skipped','blocked','auto_sent') NOT NULL,
  `skip_reason` varchar(64) DEFAULT NULL,
  `draft_id` char(36) DEFAULT NULL,
  `handoff_id` char(36) DEFAULT NULL,
  `classification_json` longtext DEFAULT NULL,
  `retrieval_json` longtext DEFAULT NULL,
  `audit_json` longtext DEFAULT NULL,
  `models_json` longtext DEFAULT NULL,
  `tokens_in` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_out` int(10) unsigned NOT NULL DEFAULT 0,
  `latency_ms` int(10) unsigned NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `tools_json` mediumtext DEFAULT NULL,
  `risk_level` varchar(8) DEFAULT NULL,
  `knowledge_versions_json` text DEFAULT NULL,
  `autonomy_running` varchar(16) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `bot_turns_lead_idx` (`workspace_id`,`lead_id`,`created_at`),
  KEY `bot_turns_campaign_idx` (`workspace_id`,`campaign_id`,`created_at`),
  KEY `bot_turns_workspace_intent_idx` (`workspace_id`,`intent`,`created_at`),
  KEY `bot_turns_ws_created_idx` (`workspace_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `brain_check_cache` (
  `workspace_id` varchar(255) NOT NULL,
  `cache_key` char(64) NOT NULL,
  `kind` varchar(24) NOT NULL,
  `result_json` longtext NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`cache_key`),
  KEY `brain_check_cache_age_idx` (`workspace_id`,`created_at`),
  CONSTRAINT `chk_brain_check_cache_json` CHECK (json_valid(`result_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `brain_check_findings` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `fingerprint` char(32) NOT NULL,
  `check_id` varchar(40) NOT NULL,
  `area` varchar(24) NOT NULL,
  `severity` enum('high','medium','low','info') NOT NULL,
  `title` varchar(300) NOT NULL,
  `detail` text DEFAULT NULL,
  `evidence_json` longtext DEFAULT NULL,
  `fix_json` longtext DEFAULT NULL,
  `status` enum('open','dismissed','fixed','snoozed') NOT NULL DEFAULT 'open',
  `snoozed_until` datetime(3) DEFAULT NULL,
  `first_run_id` char(36) DEFAULT NULL,
  `last_run_id` char(36) DEFAULT NULL,
  `first_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `resolved_at` datetime(3) DEFAULT NULL,
  `decided_by` varchar(255) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `decision_note` varchar(300) DEFAULT NULL,
  `fix_action_id` char(36) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`id`),
  UNIQUE KEY `brain_check_findings_fp_uq` (`workspace_id`,`fingerprint`),
  KEY `brain_check_findings_status_idx` (`workspace_id`,`status`,`severity`),
  KEY `brain_check_findings_area_idx` (`workspace_id`,`area`,`status`),
  CONSTRAINT `chk_brain_check_findings_evidence` CHECK (`evidence_json` is null or json_valid(`evidence_json`)),
  CONSTRAINT `chk_brain_check_findings_fix` CHECK (`fix_json` is null or json_valid(`fix_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `brain_check_runs` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `trigger_source` enum('manual','weekly','debounced','agent') NOT NULL DEFAULT 'manual',
  `status` enum('running','done','failed') NOT NULL DEFAULT 'running',
  `cached` tinyint(1) NOT NULL DEFAULT 0,
  `model_state` varchar(24) NOT NULL DEFAULT 'not_requested',
  `inputs_hash` char(64) DEFAULT NULL,
  `score` tinyint(3) unsigned DEFAULT NULL,
  `components_json` longtext DEFAULT NULL,
  `findings_open` int(10) unsigned NOT NULL DEFAULT 0,
  `findings_new` int(10) unsigned NOT NULL DEFAULT 0,
  `findings_resolved` int(10) unsigned NOT NULL DEFAULT 0,
  `calls` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_in` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_out` int(10) unsigned NOT NULL DEFAULT 0,
  `error` varchar(300) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `started_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`id`),
  KEY `brain_check_runs_recent_idx` (`workspace_id`,`started_at`),
  CONSTRAINT `chk_brain_check_runs_components` CHECK (`components_json` is null or json_valid(`components_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `brain_check_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `model_checks_enabled` tinyint(1) NOT NULL DEFAULT 0,
  `weekly_enabled` tinyint(1) NOT NULL DEFAULT 1,
  `run_max_calls` smallint(5) unsigned DEFAULT NULL,
  `fill_max_calls` smallint(5) unsigned DEFAULT NULL,
  `day_max_calls` smallint(5) unsigned DEFAULT NULL,
  `day_max_tokens` int(10) unsigned DEFAULT NULL,
  `dirty_at` datetime(3) DEFAULT NULL,
  `last_weekly_at` datetime(3) DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `brain_model_usage` (
  `workspace_id` varchar(255) NOT NULL,
  `day` date NOT NULL,
  `calls` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_in` bigint(20) unsigned NOT NULL DEFAULT 0,
  `tokens_out` bigint(20) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`workspace_id`,`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `brand_audit_log` (
  `id` char(36) NOT NULL,
  `user_id` char(36) NOT NULL,
  `organization_id` char(36) DEFAULT NULL,
  `action` varchar(64) NOT NULL,
  `fields` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`fields`)),
  `before_values` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`before_values`)),
  `after_values` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`after_values`)),
  `source` varchar(32) NOT NULL,
  `ip_address` varchar(64) DEFAULT NULL,
  `user_agent` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `idx_audit_user` (`user_id`),
  KEY `idx_audit_org` (`organization_id`),
  KEY `idx_audit_action` (`action`),
  KEY `idx_audit_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `business_icp_segments` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `name` varchar(120) NOT NULL,
  `is_primary` tinyint(1) NOT NULL DEFAULT 0,
  `primary_key` tinyint(1) GENERATED ALWAYS AS (case when `is_primary` = 1 then 1 else NULL end) STORED,
  `summary` text DEFAULT NULL,
  `titles` longtext DEFAULT NULL,
  `industries` longtext DEFAULT NULL,
  `company_sizes` longtext DEFAULT NULL,
  `regions` longtext DEFAULT NULL,
  `pains` longtext DEFAULT NULL,
  `exclusions` longtext DEFAULT NULL,
  `angle` text DEFAULT NULL,
  `position` int(11) NOT NULL DEFAULT 0,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`id`),
  UNIQUE KEY `business_icp_segments_primary_uq` (`workspace_id`,`primary_key`),
  KEY `business_icp_segments_pos_idx` (`workspace_id`,`position`),
  CONSTRAINT `chk_bis_titles` CHECK (`titles` is null or json_valid(`titles`)),
  CONSTRAINT `chk_bis_industries` CHECK (`industries` is null or json_valid(`industries`)),
  CONSTRAINT `chk_bis_sizes` CHECK (`company_sizes` is null or json_valid(`company_sizes`)),
  CONSTRAINT `chk_bis_regions` CHECK (`regions` is null or json_valid(`regions`)),
  CONSTRAINT `chk_bis_pains` CHECK (`pains` is null or json_valid(`pains`)),
  CONSTRAINT `chk_bis_exclusions` CHECK (`exclusions` is null or json_valid(`exclusions`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `business_keywords` (
  `workspace_id` varchar(255) NOT NULL,
  `keyword` varchar(200) NOT NULL,
  `position` int(11) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`keyword`),
  KEY `business_keywords_pos_idx` (`workspace_id`,`position`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `business_profiles` (
  `workspace_id` varchar(255) NOT NULL,
  `what_we_do` text DEFAULT NULL,
  `what_we_sell` text DEFAULT NULL,
  `offer_summary` text DEFAULT NULL,
  `proof_points` longtext DEFAULT NULL,
  `competitors` longtext DEFAULT NULL,
  `how_we_sell` text DEFAULT NULL,
  `red_lines` longtext DEFAULT NULL,
  `meetings_good_fit_only` tinyint(1) NOT NULL DEFAULT 0,
  `revision` int(10) unsigned NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`),
  CONSTRAINT `chk_business_profiles_proof` CHECK (`proof_points` is null or json_valid(`proof_points`)),
  CONSTRAINT `chk_business_profiles_competitors` CHECK (`competitors` is null or json_valid(`competitors`)),
  CONSTRAINT `chk_business_profiles_red_lines` CHECK (`red_lines` is null or json_valid(`red_lines`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `business_voices` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `user_id` varchar(255) DEFAULT NULL,
  `user_key` varchar(255) GENERATED ALWAYS AS (coalesce(`user_id`,'')) STORED,
  `voice_prompt` text DEFAULT NULL,
  `tone` varchar(50) DEFAULT NULL,
  `post_style` varchar(50) DEFAULT NULL,
  `audience` varchar(500) DEFAULT NULL,
  `forbidden_words` longtext DEFAULT NULL,
  `example_post_ids` longtext DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`id`),
  UNIQUE KEY `business_voices_user_uq` (`workspace_id`,`user_key`),
  CONSTRAINT `chk_bv_forbidden` CHECK (`forbidden_words` is null or json_valid(`forbidden_words`)),
  CONSTRAINT `chk_bv_examples` CHECK (`example_post_ids` is null or json_valid(`example_post_ids`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `calendar_connections` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `provider` varchar(32) NOT NULL,
  `account_email` varchar(255) NOT NULL,
  `scopes` text DEFAULT NULL,
  `refresh_token_enc` text DEFAULT NULL,
  `access_token_enc` text DEFAULT NULL,
  `access_token_expires_at` datetime(3) DEFAULT NULL,
  `metadata_enc` text DEFAULT NULL,
  `status` enum('active','revoked','error') NOT NULL DEFAULT 'active',
  `last_error` varchar(255) DEFAULT NULL,
  `last_error_at` datetime(3) DEFAULT NULL,
  `connected_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `revoked_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `calendar_connections_account_uq` (`workspace_id`,`user_id`,`provider`,`account_email`) USING HASH,
  KEY `calendar_connections_status_idx` (`workspace_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `calendar_external_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `connection_id` char(36) NOT NULL,
  `calendar_id` char(36) NOT NULL,
  `external_event_id` varchar(255) NOT NULL,
  `etag` varchar(128) DEFAULT NULL,
  `updated_remote_at` datetime(3) DEFAULT NULL,
  `status` enum('confirmed','tentative','cancelled') NOT NULL DEFAULT 'confirmed',
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `is_all_day` tinyint(1) NOT NULL DEFAULT 0,
  `transparency` enum('busy','free') NOT NULL DEFAULT 'busy',
  `event_type` varchar(24) NOT NULL DEFAULT 'default',
  `summary` varchar(255) DEFAULT NULL,
  `booking_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `calendar_external_events_event_uq` (`workspace_id`,`calendar_id`,`external_event_id`),
  KEY `calendar_external_events_range_idx` (`workspace_id`,`calendar_id`,`starts_at`,`ends_at`),
  KEY `calendar_external_events_booking_idx` (`workspace_id`,`booking_id`),
  KEY `calendar_external_events_conn_idx` (`workspace_id`,`connection_id`),
  CONSTRAINT `chk_calendar_external_events_range` CHECK (`starts_at` <= `ends_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `calendar_oauth_states` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `state_hash` char(64) NOT NULL,
  `code_verifier_enc` text NOT NULL,
  `binder_hash` char(64) DEFAULT NULL,
  `redirect_origin` varchar(255) DEFAULT NULL,
  `redirect_path` varchar(255) NOT NULL DEFAULT '/settings?tab=calendar',
  `scopes` text DEFAULT NULL,
  `expires_at` datetime(3) NOT NULL,
  `used_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `calendar_oauth_states_hash_uq` (`state_hash`),
  KEY `calendar_oauth_states_owner_idx` (`workspace_id`,`user_id`,`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `calendar_sync_state` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `connection_id` char(36) NOT NULL,
  `calendar_id` char(36) NOT NULL,
  `sync_token` text DEFAULT NULL,
  `status` enum('pending','ok','error','needs_reconnect','no_access') NOT NULL DEFAULT 'pending',
  `last_error` varchar(255) DEFAULT NULL,
  `consecutive_failures` int(10) unsigned NOT NULL DEFAULT 0,
  `last_synced_at` datetime(3) DEFAULT NULL,
  `last_attempt_at` datetime(3) DEFAULT NULL,
  `last_full_sync_at` datetime(3) DEFAULT NULL,
  `next_attempt_at` datetime(3) DEFAULT NULL,
  `sync_requested_at` datetime(3) DEFAULT NULL,
  `locked_until` datetime(3) DEFAULT NULL,
  `lock_owner` varchar(64) DEFAULT NULL,
  `reauth_notified_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `calendar_sync_state_calendar_uq` (`workspace_id`,`calendar_id`),
  KEY `calendar_sync_state_conn_idx` (`workspace_id`,`connection_id`),
  KEY `calendar_sync_state_due_idx` (`status`,`next_attempt_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `calendar_watch_channels` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `connection_id` char(36) NOT NULL,
  `calendar_id` char(36) NOT NULL,
  `channel_id` varchar(64) NOT NULL,
  `token_hash` char(64) NOT NULL,
  `resource_id_hash` char(64) DEFAULT NULL,
  `resource_id_enc` text DEFAULT NULL,
  `status` enum('pending','active','stopping','stopped','expired','failed') NOT NULL DEFAULT 'pending',
  `expires_at` datetime(3) DEFAULT NULL,
  `last_message_number` bigint(20) unsigned NOT NULL DEFAULT 0,
  `last_notified_at` datetime(3) DEFAULT NULL,
  `notification_count` int(10) unsigned NOT NULL DEFAULT 0,
  `stopped_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `calendar_watch_channels_channel_uq` (`channel_id`),
  KEY `calendar_watch_channels_calendar_idx` (`workspace_id`,`calendar_id`,`status`),
  KEY `calendar_watch_channels_conn_idx` (`workspace_id`,`connection_id`),
  KEY `calendar_watch_channels_expiry_idx` (`status`,`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `calendars` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `connection_id` char(36) NOT NULL,
  `external_id` varchar(255) NOT NULL,
  `summary` varchar(255) NOT NULL DEFAULT '',
  `time_zone` varchar(64) DEFAULT NULL,
  `access_role` varchar(32) NOT NULL DEFAULT 'reader',
  `is_primary` tinyint(1) NOT NULL DEFAULT 0,
  `selected_for_availability` tinyint(1) NOT NULL DEFAULT 0,
  `selected_for_booking` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `show_titles` tinyint(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `calendars_external_uq` (`workspace_id`,`connection_id`,`external_id`),
  KEY `calendars_selection_idx` (`workspace_id`,`selected_for_availability`,`selected_for_booking`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `campaign_metrics` (
  `id` char(36) NOT NULL,
  `campaign_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `daily_metrics` text NOT NULL DEFAULT '[]',
  `last_updated` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `campaign_id` (`campaign_id`),
  KEY `campaign_metrics_workspace_idx` (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `campaign_outcomes` (
  `id` char(36) NOT NULL,
  `campaign_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `sequence` text NOT NULL,
  `final_status` varchar(50) DEFAULT NULL,
  `total_actions` bigint(20) DEFAULT NULL,
  `time_to_convert` bigint(20) DEFAULT NULL,
  `reply_rate` double DEFAULT NULL,
  `lead_profile_features` text DEFAULT NULL,
  `timing_features` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `campaign_outcomes_campaign_id_idx` (`campaign_id`),
  KEY `campaign_outcomes_lead_id_idx` (`lead_id`),
  KEY `campaign_outcomes_final_status_idx` (`final_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `campaigns` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `user_id` varchar(255) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `start_date` datetime(3) DEFAULT NULL,
  `keywords` text DEFAULT NULL,
  `selected_filters` text DEFAULT NULL,
  `flow_settings` text DEFAULT NULL,
  `post_url` varchar(2000) DEFAULT NULL,
  `sales_nav_url` varchar(2000) DEFAULT NULL,
  `sales_nav_filters` text DEFAULT NULL,
  `urls` text DEFAULT NULL,
  `working_hours` text DEFAULT NULL,
  `follow_up_messages` text DEFAULT NULL,
  `message_template` text DEFAULT NULL,
  `import_status` varchar(50) DEFAULT NULL,
  `import_progress` bigint(20) DEFAULT NULL,
  `import_target_count` bigint(20) DEFAULT NULL,
  `import_last_error` varchar(2000) DEFAULT NULL,
  `leads_at_start_of_import_job` bigint(20) DEFAULT NULL,
  `enable_react_to_post` tinyint(1) DEFAULT NULL,
  `react_delay_days` bigint(20) DEFAULT NULL,
  `react_delay_hours` bigint(20) DEFAULT NULL,
  `enable_endorse_skill` tinyint(1) DEFAULT NULL,
  `endorse_delay_days` bigint(20) DEFAULT NULL,
  `endorse_delay_hours` bigint(20) DEFAULT NULL,
  `enable_withdraw_request` tinyint(1) DEFAULT NULL,
  `withdraw_delay_days` bigint(20) DEFAULT NULL,
  `daily_limit` bigint(20) DEFAULT NULL,
  `total_leads` bigint(20) DEFAULT 0,
  `source_type` varchar(50) DEFAULT NULL,
  `sent_count` bigint(20) DEFAULT 0,
  `accepted_count` bigint(20) DEFAULT 0,
  `messages_sent_count` bigint(20) DEFAULT 0,
  `profile_views_count` bigint(20) DEFAULT 0,
  `replies_received_count` bigint(20) DEFAULT 0,
  `inmails_sent_count` bigint(20) DEFAULT 0,
  `lead_sheet_id` varchar(255) DEFAULT NULL,
  `lead_sheet_type` varchar(50) DEFAULT NULL,
  `enable_ai_conversation` tinyint(1) DEFAULT 0,
  `ai_conversation_goal` varchar(50) DEFAULT NULL,
  `ai_conversation_max_exchanges` bigint(20) DEFAULT NULL,
  `ai_conversation_system_instructions` text DEFAULT NULL,
  `ai_conversation_sop_document_id` varchar(255) DEFAULT NULL,
  `automation_json` text DEFAULT NULL,
  `search_config_json` text DEFAULT NULL,
  `import_status_json` text DEFAULT NULL,
  `schedule_timezone` varchar(50) DEFAULT 'UTC',
  `auto_reply_text` text DEFAULT NULL,
  `second_reply_text` text DEFAULT NULL,
  `second_reply_delay_days` bigint(20) DEFAULT 2,
  `enable_ai_comment_reply` tinyint(1) DEFAULT 0,
  `ai_comment_prompt` text DEFAULT NULL,
  `ai_comment_sop_document_id` varchar(255) DEFAULT NULL,
  `linkedin_account_ids` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT '[]' CHECK (json_valid(`linkedin_account_ids`)),
  `accept_incoming_requests` tinyint(1) DEFAULT 0,
  `enable_connection_request` tinyint(1) DEFAULT 1,
  `check_connection_first` tinyint(1) DEFAULT 0,
  `enable_inmail` tinyint(1) DEFAULT 0,
  `inmail_subject` varchar(500) DEFAULT NULL,
  `inmail_body` text DEFAULT NULL,
  `inmail_message` text DEFAULT NULL,
  `status` varchar(50) DEFAULT 'draft',
  `linkedin_account_id` varchar(255) DEFAULT NULL,
  `enable_email` tinyint(1) DEFAULT 0,
  `email_account_id` varchar(255) DEFAULT NULL,
  `emails_sent_count` bigint(20) DEFAULT 0,
  `email_replies_count` bigint(20) DEFAULT 0,
  `connection_note_attachments` text DEFAULT NULL,
  `email_follow_up_messages` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `bot_paused` tinyint(1) NOT NULL DEFAULT 0,
  `bot_paused_at` datetime(3) DEFAULT NULL,
  `bot_paused_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `campaigns_workspace_idx` (`workspace_id`),
  KEY `campaigns_status_idx` (`status`),
  KEY `campaigns_workspace_status_idx` (`workspace_id`,`status`),
  KEY `campaigns_leadsheet_idx` (`lead_sheet_id`),
  KEY `campaigns_account_idx` (`linkedin_account_id`),
  KEY `campaigns_user_id_idx` (`user_id`),
  KEY `campaigns_import_status_idx` (`import_status`),
  KEY `campaigns_linkedin_account_ids_idx` (`linkedin_account_ids`(255)),
  KEY `campaigns_email_account_id_idx` (`email_account_id`),
  KEY `campaigns_enable_email_idx` (`enable_email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `canvas_edges` (
  `id` varchar(64) NOT NULL,
  `canvas_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `source_node` varchar(64) NOT NULL,
  `target_node` varchar(64) NOT NULL,
  `source_handle` varchar(16) DEFAULT NULL,
  `target_handle` varchar(16) DEFAULT NULL,
  `label` varchar(200) DEFAULT NULL,
  `style_json` longtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`canvas_id`,`id`),
  KEY `canvas_edges_workspace_idx` (`workspace_id`,`canvas_id`),
  KEY `canvas_edges_source_idx` (`canvas_id`,`source_node`),
  KEY `canvas_edges_target_idx` (`canvas_id`,`target_node`),
  CONSTRAINT `chk_canvas_edges_style_json` CHECK (`style_json` is null or json_valid(`style_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `canvas_nodes` (
  `id` varchar(64) NOT NULL,
  `canvas_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `kind` enum('note','text','shape','frame','record','image_url_placeholder') NOT NULL,
  `x` double NOT NULL DEFAULT 0,
  `y` double NOT NULL DEFAULT 0,
  `width` double NOT NULL DEFAULT 200,
  `height` double NOT NULL DEFAULT 120,
  `z` int(11) NOT NULL DEFAULT 0,
  `parent_id` varchar(64) DEFAULT NULL,
  `style_json` longtext DEFAULT NULL,
  `text_md` text DEFAULT NULL,
  `record_type` varchar(32) DEFAULT NULL,
  `record_id` varchar(128) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`canvas_id`,`id`),
  KEY `canvas_nodes_workspace_idx` (`workspace_id`,`canvas_id`),
  KEY `canvas_nodes_record_idx` (`workspace_id`,`record_type`,`record_id`),
  CONSTRAINT `chk_canvas_nodes_style_json` CHECK (`style_json` is null or json_valid(`style_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `canvas_proposals` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `canvas_id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `base_version` int(10) unsigned NOT NULL,
  `operations_json` longtext NOT NULL,
  `reason` varchar(500) DEFAULT NULL,
  `status` enum('pending','accepting','accepted','rejected','stale') NOT NULL DEFAULT 'pending',
  `resolved_by` varchar(255) DEFAULT NULL,
  `resolved_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `canvas_proposals_canvas_idx` (`workspace_id`,`canvas_id`,`status`,`created_at`),
  CONSTRAINT `chk_canvas_proposals_ops_json` CHECK (json_valid(`operations_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `canvases` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `title` varchar(200) NOT NULL,
  `description` varchar(1000) DEFAULT NULL,
  `created_by` varchar(255) NOT NULL,
  `visibility` enum('workspace','private') NOT NULL DEFAULT 'workspace',
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `thumbnail_url` varchar(512) DEFAULT NULL,
  `archived_at` datetime(3) DEFAULT NULL,
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `canvases_list_idx` (`workspace_id`,`deleted_at`,`archived_at`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_application_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `application_id` char(36) NOT NULL,
  `kind` varchar(24) NOT NULL,
  `from_stage` varchar(24) DEFAULT NULL,
  `to_stage` varchar(24) DEFAULT NULL,
  `body` text DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `idx_career_events_app` (`application_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_applications` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `job_id` char(36) DEFAULT NULL,
  `title` varchar(300) NOT NULL,
  `company_name` varchar(255) NOT NULL DEFAULT '',
  `company_linkedin_id` varchar(64) DEFAULT NULL,
  `location` varchar(255) DEFAULT NULL,
  `url` varchar(1000) DEFAULT NULL,
  `description` mediumtext DEFAULT NULL,
  `stage` varchar(24) NOT NULL DEFAULT 'saved',
  `stage_at` datetime(3) DEFAULT NULL,
  `applied_at` date DEFAULT NULL,
  `salary_min` int(11) DEFAULT NULL,
  `salary_max` int(11) DEFAULT NULL,
  `salary_currency` varchar(3) DEFAULT NULL,
  `next_step` varchar(300) DEFAULT NULL,
  `reminder_at` datetime(3) DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `fit_score` tinyint(3) unsigned DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_career_app_job` (`workspace_id`,`user_id`,`job_id`),
  KEY `idx_career_app_owner_stage` (`workspace_id`,`user_id`,`stage`),
  KEY `idx_career_app_reminder` (`workspace_id`,`user_id`,`reminder_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_contacts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `application_id` char(36) NOT NULL,
  `role` varchar(24) NOT NULL DEFAULT 'other',
  `name` varchar(255) NOT NULL,
  `headline` varchar(500) DEFAULT NULL,
  `profile_url` varchar(1000) DEFAULT NULL,
  `provider_id` varchar(128) NOT NULL,
  `network_distance` tinyint(4) DEFAULT NULL,
  `why` varchar(300) DEFAULT NULL,
  `status` varchar(24) NOT NULL DEFAULT 'to_contact',
  `note_draft` text DEFAULT NULL,
  `lead_sheet_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_career_contact` (`application_id`,`provider_id`),
  KEY `idx_career_contacts_owner` (`workspace_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_documents` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `application_id` char(36) DEFAULT NULL,
  `kind` varchar(32) NOT NULL,
  `body_json` mediumtext NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `idx_career_docs_owner` (`workspace_id`,`user_id`,`application_id`,`kind`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_jobs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `linkedin_job_id` varchar(64) NOT NULL,
  `title` varchar(300) NOT NULL DEFAULT '',
  `company_name` varchar(255) DEFAULT NULL,
  `company_linkedin_id` varchar(64) DEFAULT NULL,
  `location` varchar(255) DEFAULT NULL,
  `url` varchar(1000) DEFAULT NULL,
  `posted_at` datetime(3) DEFAULT NULL,
  `applicants` int(11) DEFAULT NULL,
  `description` mediumtext DEFAULT NULL,
  `detail_fetched_at` datetime(3) DEFAULT NULL,
  `company_about` text DEFAULT NULL,
  `company_size` int(11) DEFAULT NULL,
  `company_industry` varchar(160) DEFAULT NULL,
  `company_fetched_at` datetime(3) DEFAULT NULL,
  `source` varchar(16) NOT NULL DEFAULT 'search',
  `saved_search_id` char(36) DEFAULT NULL,
  `alert_new` tinyint(1) NOT NULL DEFAULT 0,
  `dismissed` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_career_jobs_owner_job` (`workspace_id`,`user_id`,`linkedin_job_id`),
  KEY `idx_career_jobs_alert` (`workspace_id`,`user_id`,`alert_new`,`dismissed`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_profiles` (
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `target_titles` text DEFAULT NULL,
  `target_locations` text DEFAULT NULL,
  `seniority` varchar(200) DEFAULT NULL,
  `work_modes` varchar(100) DEFAULT NULL,
  `min_salary` int(11) DEFAULT NULL,
  `salary_currency` varchar(3) DEFAULT NULL,
  `resume_text` mediumtext DEFAULT NULL,
  `highlights` text DEFAULT NULL,
  `linkedin_snapshot` mediumtext DEFAULT NULL,
  `linkedin_read_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `career_saved_searches` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(120) NOT NULL,
  `filters_json` text NOT NULL,
  `alert_enabled` tinyint(1) NOT NULL DEFAULT 0,
  `alert_last_run_at` datetime(3) DEFAULT NULL,
  `alert_last_status` varchar(32) DEFAULT NULL,
  `alert_last_new` int(11) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `idx_career_searches_owner` (`workspace_id`,`user_id`),
  KEY `idx_career_searches_alert` (`alert_enabled`,`alert_last_run_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `channel_suppressions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `channel` varchar(24) NOT NULL,
  `identifier_norm` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `person_id` char(36) DEFAULT NULL,
  `reason` varchar(24) NOT NULL,
  `source` varchar(48) NOT NULL,
  `source_ref` varchar(191) DEFAULT NULL,
  `evidence_json` longtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `lifted_at` datetime(3) DEFAULT NULL,
  `lifted_by_user_id` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `channel_suppressions_uq` (`workspace_id`,`channel`,`identifier_norm`),
  KEY `channel_suppressions_person_idx` (`workspace_id`,`person_id`),
  KEY `channel_suppressions_list_idx` (`workspace_id`,`lifted_at`,`created_at`),
  CONSTRAINT `chk_channel_suppressions_evidence_json` CHECK (`evidence_json` is null or json_valid(`evidence_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `chat_webhook_events` (
  `workspace_id` varchar(255) NOT NULL,
  `message_id` varchar(255) NOT NULL,
  `direction` varchar(8) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`message_id`,`direction`),
  KEY `chat_webhook_events_created_idx` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `comms_attachments` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `message_id` char(36) NOT NULL,
  `file_id` char(36) DEFAULT NULL,
  `name` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `comms_attachments_message_idx` (`workspace_id`,`message_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `comms_conversations` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `kind` enum('channel','dm','record') NOT NULL,
  `unique_key` varchar(191) NOT NULL,
  `name` varchar(80) DEFAULT NULL,
  `topic` varchar(250) DEFAULT NULL,
  `visibility` enum('public','private') NOT NULL DEFAULT 'private',
  `parent_type` varchar(32) DEFAULT NULL,
  `parent_id` varchar(128) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `archived_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `comms_conversations_key_uq` (`workspace_id`,`unique_key`),
  KEY `comms_conversations_kind_idx` (`workspace_id`,`kind`,`archived_at`),
  KEY `comms_conversations_parent_idx` (`workspace_id`,`parent_type`,`parent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `comms_members` (
  `conversation_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `role` enum('owner','member') NOT NULL DEFAULT 'member',
  `last_read_seq` bigint(20) unsigned NOT NULL DEFAULT 0,
  `last_read_message_id` char(36) DEFAULT NULL,
  `muted` tinyint(1) NOT NULL DEFAULT 0,
  `notify_level` enum('all','mentions','none') NOT NULL DEFAULT 'mentions',
  `joined_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`conversation_id`,`user_id`),
  KEY `comms_members_user_idx` (`workspace_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `comms_messages` (
  `id` char(36) NOT NULL,
  `seq` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `workspace_id` varchar(255) NOT NULL,
  `conversation_id` char(36) NOT NULL,
  `thread_root_id` char(36) DEFAULT NULL,
  `author_kind` enum('user','agent') NOT NULL DEFAULT 'user',
  `author_user_id` varchar(255) DEFAULT NULL,
  `body_md` mediumtext NOT NULL,
  `mentions_json` text DEFAULT NULL,
  `agent_requested` tinyint(1) NOT NULL DEFAULT 0,
  `edited_at` datetime(3) DEFAULT NULL,
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `comms_messages_seq_uq` (`seq`),
  KEY `comms_messages_conv_idx` (`workspace_id`,`conversation_id`,`thread_root_id`,`seq`),
  KEY `comms_messages_thread_idx` (`thread_root_id`,`seq`),
  KEY `comms_messages_agent_idx` (`workspace_id`,`agent_requested`,`seq`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `comms_reactions` (
  `message_id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `emoji` varchar(32) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`message_id`,`user_id`,`emoji`),
  KEY `comms_reactions_ws_idx` (`workspace_id`,`message_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `community_radar_communities` (
  `source` varchar(20) NOT NULL,
  `name` varchar(120) NOT NULL,
  `url` varchar(500) DEFAULT NULL,
  `fit` varchar(10) NOT NULL DEFAULT 'unknown',
  `members` int(11) DEFAULT NULL,
  `self_promo_policy` varchar(30) NOT NULL DEFAULT 'unknown',
  `rules_summary` varchar(1000) DEFAULT NULL,
  `is_karma` tinyint(1) NOT NULL DEFAULT 0,
  `last_checked` datetime DEFAULT NULL,
  PRIMARY KEY (`source`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `community_radar_items` (
  `id` varchar(36) NOT NULL,
  `source` varchar(20) NOT NULL,
  `external_id` varchar(100) NOT NULL,
  `kind` varchar(20) NOT NULL DEFAULT 'post',
  `url` varchar(1000) NOT NULL,
  `title` varchar(500) NOT NULL DEFAULT '',
  `body` text DEFAULT NULL,
  `community` varchar(120) NOT NULL DEFAULT '',
  `author` varchar(120) DEFAULT NULL,
  `posted_at` datetime NOT NULL,
  `comments` int(11) NOT NULL DEFAULT 0,
  `score` int(11) NOT NULL DEFAULT 0,
  `is_karma` tinyint(1) NOT NULL DEFAULT 0,
  `trending_at` datetime DEFAULT NULL,
  `keyword_hits` int(11) NOT NULL DEFAULT 0,
  `matched_keywords` varchar(500) DEFAULT NULL,
  `relevance` int(11) DEFAULT NULL,
  `intent` varchar(30) DEFAULT NULL,
  `fits` tinyint(1) DEFAULT NULL,
  `mention_allowed` tinyint(1) DEFAULT NULL,
  `help_only` tinyint(1) NOT NULL DEFAULT 0,
  `angle` varchar(500) DEFAULT NULL,
  `why` varchar(1000) DEFAULT NULL,
  `draft` text DEFAULT NULL,
  `timing_score` int(11) NOT NULL DEFAULT 0,
  `timing_note` varchar(300) DEFAULT NULL,
  `analysis_claimed_at` datetime DEFAULT NULL,
  `analysed_at` datetime DEFAULT NULL,
  `analysis_error` varchar(300) DEFAULT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'new',
  `status_by` varchar(255) DEFAULT NULL,
  `status_at` datetime DEFAULT NULL,
  `emailed_at` datetime DEFAULT NULL,
  `first_seen_at` datetime NOT NULL DEFAULT current_timestamp(),
  `last_seen_at` datetime NOT NULL DEFAULT current_timestamp(),
  `origin` varchar(20) NOT NULL DEFAULT 'scan',
  `talking_points` text DEFAULT NULL,
  `variants` text DEFAULT NULL,
  `promoter` varchar(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_crad_source_ext` (`source`,`external_id`),
  KEY `idx_crad_status` (`status`,`analysed_at`),
  KEY `idx_crad_digest` (`emailed_at`,`analysed_at`),
  KEY `idx_crad_claim` (`analysis_claimed_at`,`is_karma`,`keyword_hits`),
  KEY `idx_crad_posted` (`posted_at`),
  KEY `idx_crad_trending` (`trending_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `community_radar_runs` (
  `id` varchar(36) NOT NULL,
  `kind` varchar(20) NOT NULL,
  `trigger_by` varchar(255) NOT NULL DEFAULT 'cron',
  `status` varchar(20) NOT NULL DEFAULT 'running',
  `started_at` datetime NOT NULL DEFAULT current_timestamp(),
  `finished_at` datetime DEFAULT NULL,
  `stats` text DEFAULT NULL,
  `errors` text DEFAULT NULL,
  `source` varchar(40) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_crad_runs_started` (`kind`,`started_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `community_radar_settings` (
  `setting_key` varchar(60) NOT NULL,
  `value` longtext NOT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `community_radar_tweets` (
  `id` varchar(36) NOT NULL,
  `tweet_date` date NOT NULL,
  `tweet` text NOT NULL,
  `why` text DEFAULT NULL,
  `alternatives` text DEFAULT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'new',
  `status_by` varchar(255) DEFAULT NULL,
  `status_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_crad_tweet_date` (`tweet_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `companies` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL DEFAULT '',
  `domain` varchar(255) DEFAULT NULL,
  `linkedin_company_id` varchar(64) DEFAULT NULL,
  `website` varchar(500) DEFAULT NULL,
  `logo_url` varchar(1000) DEFAULT NULL,
  `industry` varchar(255) DEFAULT NULL,
  `size` varchar(64) DEFAULT NULL,
  `owner_user_id` varchar(255) DEFAULT NULL,
  `hidden` tinyint(1) NOT NULL DEFAULT 0,
  `source` varchar(32) NOT NULL DEFAULT 'backfill',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `companies_workspace_name_idx` (`workspace_id`,`name`),
  KEY `companies_workspace_owner_idx` (`workspace_id`,`owner_user_id`),
  KEY `companies_workspace_updated_idx` (`workspace_id`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `company_evidence` (
  `company_id` varchar(64) NOT NULL,
  `evidence` longtext DEFAULT NULL,
  `fetched_at` datetime(3) NOT NULL,
  PRIMARY KEY (`company_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `company_identifiers` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `company_id` char(36) NOT NULL,
  `kind` enum('linkedin_company_id','domain','name_alt') NOT NULL,
  `value_norm` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `company_identifiers_uq` (`workspace_id`,`kind`,`value_norm`),
  KEY `company_identifiers_company_idx` (`workspace_id`,`company_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `company_site_tech` (
  `company_id` varchar(64) NOT NULL,
  `technologies` text DEFAULT NULL,
  `ok` tinyint(1) NOT NULL DEFAULT 1,
  `fetched_at` datetime(3) NOT NULL,
  PRIMARY KEY (`company_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `consent_records` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `person_id` char(36) DEFAULT NULL,
  `channel` varchar(24) NOT NULL,
  `identifier_norm` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `status` varchar(16) NOT NULL,
  `legal_basis` varchar(32) NOT NULL DEFAULT 'unknown',
  `source` varchar(48) NOT NULL,
  `source_ref` varchar(191) DEFAULT NULL,
  `evidence_json` longtext DEFAULT NULL,
  `recorded_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `consent_records_source_uq` (`workspace_id`,`source`,`source_ref`),
  KEY `consent_records_identifier_idx` (`workspace_id`,`channel`,`identifier_norm`,`recorded_at`),
  KEY `consent_records_person_idx` (`workspace_id`,`person_id`,`recorded_at`),
  CONSTRAINT `chk_consent_records_evidence_json` CHECK (`evidence_json` is null or json_valid(`evidence_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `contact_suppressions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `key_kind` enum('provider_id','lead_id') NOT NULL,
  `key_hash` char(64) NOT NULL,
  `provider_id` varchar(255) DEFAULT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `reason` enum('stop_request','abuse','complaint','manual') NOT NULL,
  `language` varchar(8) DEFAULT NULL,
  `rule_id` varchar(64) DEFAULT NULL,
  `source_message_id` varchar(255) DEFAULT NULL,
  `created_by_user_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `lifted_at` datetime(3) DEFAULT NULL,
  `lifted_by_user_id` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `contact_suppressions_key_uq` (`workspace_id`,`key_hash`),
  KEY `contact_suppressions_lead_idx` (`workspace_id`,`lead_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `content_automation_settings` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `keywords` longtext NOT NULL,
  `icp` longtext DEFAULT NULL,
  `working_hours` longtext DEFAULT NULL,
  `schedule_timezone` varchar(64) NOT NULL DEFAULT 'UTC',
  `daily_comment_limit` int(11) NOT NULL DEFAULT 10,
  `run_until` date DEFAULT NULL,
  `comments_use_voice` tinyint(1) NOT NULL DEFAULT 1,
  `trend_monitor_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `content_automation_settings_workspace_uq` (`workspace_id`),
  CONSTRAINT `chk_content_automation_keywords_json` CHECK (json_valid(`keywords`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_alert_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `config_json` text NOT NULL,
  `revision` int(10) unsigned NOT NULL DEFAULT 1,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_alert_state` (
  `workspace_id` varchar(255) NOT NULL,
  `fingerprint` varchar(190) NOT NULL,
  `type` varchar(40) NOT NULL,
  `first_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_notified_at` datetime(3) DEFAULT NULL,
  `notified_count` int(10) unsigned NOT NULL DEFAULT 0,
  `cleared_at` datetime(3) DEFAULT NULL,
  `payload_json` mediumtext DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`fingerprint`),
  KEY `copilot_alert_state_type_idx` (`workspace_id`,`type`,`last_seen_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_briefings` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `kind` enum('daily','weekly') NOT NULL,
  `period_key` varchar(16) NOT NULL,
  `items_json` mediumtext NOT NULL,
  `text` text DEFAULT NULL,
  `text_source` enum('template','model') NOT NULL DEFAULT 'template',
  `item_count` smallint(5) unsigned NOT NULL DEFAULT 0,
  `tz` varchar(64) NOT NULL DEFAULT 'UTC',
  `generated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `read_at` datetime(3) DEFAULT NULL,
  `notified_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`id`),
  UNIQUE KEY `copilot_briefings_period_uq` (`workspace_id`,`user_id`,`kind`,`period_key`),
  KEY `copilot_briefings_user_idx` (`workspace_id`,`user_id`,`generated_at`),
  KEY `copilot_briefings_retention_idx` (`generated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_interviews` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `status` enum('in_progress','review','finished') NOT NULL DEFAULT 'in_progress',
  `step` varchar(24) NOT NULL DEFAULT 'company',
  `answers_json` mediumtext NOT NULL,
  `skipped_json` varchar(400) DEFAULT NULL,
  `proposals_json` mediumtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`id`),
  KEY `copilot_interviews_user_idx` (`workspace_id`,`user_id`,`status`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_plan_steps` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `plan_id` char(36) NOT NULL,
  `position` smallint(5) unsigned NOT NULL,
  `kind` varchar(64) NOT NULL,
  `title` varchar(200) NOT NULL,
  `target` varchar(255) DEFAULT NULL,
  `args_json` mediumtext NOT NULL,
  `preview_json` text DEFAULT NULL,
  `risk` enum('low','medium','high') NOT NULL DEFAULT 'low',
  `needs_ack` tinyint(1) NOT NULL DEFAULT 0,
  `ack_at` datetime(3) DEFAULT NULL,
  `status` enum('pending','approved','running','done','failed','skipped') NOT NULL DEFAULT 'pending',
  `action_id` char(36) DEFAULT NULL,
  `entity_type` varchar(32) DEFAULT NULL,
  `entity_id` varchar(128) DEFAULT NULL,
  `open_url` varchar(255) DEFAULT NULL,
  `result_json` text DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `started_at` datetime(3) DEFAULT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `copilot_plan_steps_pos_uq` (`workspace_id`,`plan_id`,`position`),
  KEY `copilot_plan_steps_plan_idx` (`workspace_id`,`plan_id`,`status`),
  KEY `fk_copilot_plan_steps_plan` (`plan_id`),
  CONSTRAINT `fk_copilot_plan_steps_plan` FOREIGN KEY (`plan_id`) REFERENCES `copilot_plans` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_plans` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `conversation_id` char(36) DEFAULT NULL,
  `title` varchar(200) NOT NULL,
  `summary` text DEFAULT NULL,
  `status` enum('draft','approved','running','done','failed','cancelled') NOT NULL DEFAULT 'draft',
  `risk` enum('low','medium','high') NOT NULL DEFAULT 'low',
  `approval_mode` enum('all','steps') DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `approved_at` datetime(3) DEFAULT NULL,
  `started_at` datetime(3) DEFAULT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  `undone_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `copilot_plans_user_idx` (`workspace_id`,`user_id`,`created_at`),
  KEY `copilot_plans_status_idx` (`workspace_id`,`status`,`created_at`),
  KEY `copilot_plans_retention_idx` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(24) NOT NULL DEFAULT 'Xupy',
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `daily_call_budget` int(10) unsigned NOT NULL DEFAULT 300,
  `modes_json` text DEFAULT NULL,
  `ai_marking` tinyint(1) NOT NULL DEFAULT 1,
  `efficient_mode` tinyint(1) NOT NULL DEFAULT 0,
  `revision` int(10) unsigned NOT NULL DEFAULT 1,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_setup_state` (
  `workspace_id` varchar(255) NOT NULL,
  `cache_json` mediumtext DEFAULT NULL,
  `cached_at` datetime(3) DEFAULT NULL,
  `skipped_json` text DEFAULT NULL,
  `choices_json` text DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_usage` (
  `workspace_id` varchar(255) NOT NULL,
  `day` date NOT NULL,
  `calls` int(10) unsigned NOT NULL DEFAULT 0,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `copilot_user_prefs` (
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `briefing_cadence` enum('off','daily','weekly') NOT NULL DEFAULT 'off',
  `briefing_hour` tinyint(3) unsigned NOT NULL DEFAULT 8,
  `tz` varchar(64) NOT NULL DEFAULT 'UTC',
  `quiet_days_json` varchar(40) DEFAULT NULL,
  `bell` tinyint(1) NOT NULL DEFAULT 1,
  `setup_card_closed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `crm_backfill_runs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `dry_run` tinyint(1) NOT NULL DEFAULT 1,
  `status` enum('queued','running','completed','failed') NOT NULL DEFAULT 'queued',
  `cursor_lead_id` varchar(64) NOT NULL DEFAULT '',
  `stats_json` longtext DEFAULT NULL,
  `error` varchar(1000) DEFAULT NULL,
  `requested_by` varchar(255) DEFAULT NULL,
  `started_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `crm_backfill_runs_workspace_idx` (`workspace_id`,`started_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `daily_lead_companies` (
  `lead_sheet_id` char(36) NOT NULL,
  `company_id` varchar(64) NOT NULL,
  `outcome` varchar(40) NOT NULL,
  `checked_at` datetime(3) NOT NULL,
  PRIMARY KEY (`lead_sheet_id`,`company_id`),
  KEY `idx_daily_lead_companies_checked` (`lead_sheet_id`,`checked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `daily_lead_watch` (
  `workspace_id` varchar(191) NOT NULL,
  `profile_id` varchar(191) NOT NULL,
  `last_headline` varchar(500) DEFAULT NULL,
  `checked_at` datetime(3) NOT NULL,
  PRIMARY KEY (`workspace_id`,`profile_id`),
  KEY `daily_lead_watch_checked_idx` (`workspace_id`,`checked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `deals` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `pipeline_id` char(36) NOT NULL,
  `stage_id` char(36) NOT NULL,
  `title` varchar(255) NOT NULL,
  `person_id` char(36) DEFAULT NULL,
  `company_id` char(36) DEFAULT NULL,
  `value` decimal(14,2) DEFAULT NULL,
  `currency` char(3) NOT NULL DEFAULT 'USD',
  `expected_close` date DEFAULT NULL,
  `owner_user_id` varchar(255) DEFAULT NULL,
  `status` enum('open','won','lost') NOT NULL DEFAULT 'open',
  `lost_reason` varchar(500) DEFAULT NULL,
  `closed_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `deals_pipeline_stage_idx` (`workspace_id`,`pipeline_id`,`stage_id`,`updated_at`),
  KEY `deals_person_idx` (`workspace_id`,`person_id`),
  KEY `deals_company_idx` (`workspace_id`,`company_id`),
  KEY `deals_owner_idx` (`workspace_id`,`owner_user_id`),
  KEY `deals_status_idx` (`workspace_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `device_push_tokens` (
  `id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `platform` enum('ios','android','web') NOT NULL,
  `token` varchar(255) NOT NULL,
  `app_version` varchar(32) DEFAULT NULL,
  `device_name` varchar(120) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `revoked_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `device_push_tokens_token_uq` (`token`),
  KEY `device_push_tokens_user_idx` (`user_id`,`revoked_at`),
  KEY `device_push_tokens_revoked_idx` (`revoked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_ai_jobs` (
  `workspace_id` varchar(255) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `job` varchar(40) NOT NULL,
  `set_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`doc_id`,`job`),
  KEY `doc_ai_jobs_job_idx` (`workspace_id`,`job`),
  KEY `fk_doc_ai_jobs_doc` (`doc_id`),
  CONSTRAINT `fk_doc_ai_jobs_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_audience_tags` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `scope` enum('segment','campaign','lead_sheet') NOT NULL DEFAULT 'segment',
  `tag_text` varchar(100) NOT NULL,
  `entity_id` varchar(64) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `doc_audience_tags_uniq` (`workspace_id`,`doc_id`,`scope`,`tag_text`),
  KEY `doc_audience_tags_entity_idx` (`workspace_id`,`scope`,`entity_id`),
  KEY `fk_doc_audience_tags_doc` (`doc_id`),
  CONSTRAINT `fk_doc_audience_tags_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_folders` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `parent_id` char(36) DEFAULT NULL,
  `name` varchar(255) NOT NULL,
  `position` int(11) NOT NULL DEFAULT 0,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `doc_folders_tree_idx` (`workspace_id`,`parent_id`,`position`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_imports` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `source_type` enum('pdf','docx','markdown','text','paste','url') NOT NULL,
  `file_name` varchar(255) DEFAULT NULL,
  `source_url` varchar(500) DEFAULT NULL,
  `size_bytes` int(11) NOT NULL DEFAULT 0,
  `file_id` char(36) DEFAULT NULL,
  `warnings_json` text DEFAULT NULL,
  `ai_cleanup` tinyint(1) NOT NULL DEFAULT 0,
  `imported_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `doc_imports_doc_idx` (`workspace_id`,`doc_id`),
  KEY `doc_imports_recent_idx` (`workspace_id`,`created_at`),
  KEY `fk_doc_imports_doc` (`doc_id`),
  CONSTRAINT `fk_doc_imports_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_job_usage` (
  `workspace_id` varchar(255) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `job` varchar(40) NOT NULL,
  `last_used_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_version` int(11) DEFAULT NULL,
  `use_count` bigint(20) unsigned NOT NULL DEFAULT 1,
  PRIMARY KEY (`workspace_id`,`doc_id`,`job`),
  KEY `fk_doc_job_usage_doc` (`doc_id`),
  CONSTRAINT `fk_doc_job_usage_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_knowledge_chunks` (
  `workspace_id` varchar(255) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `chunk_index` int(11) NOT NULL,
  `version` int(11) NOT NULL,
  `heading_path` varchar(500) NOT NULL DEFAULT '',
  `text` text NOT NULL,
  `jobs_json` varchar(500) DEFAULT NULL,
  `refreshed_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`doc_id`,`chunk_index`),
  KEY `doc_knowledge_chunks_version_idx` (`workspace_id`,`doc_id`,`version`),
  KEY `fk_doc_knowledge_chunks_doc` (`doc_id`),
  FULLTEXT KEY `doc_knowledge_chunks_text_ft` (`text`),
  CONSTRAINT `fk_doc_knowledge_chunks_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_suggestions` (
  `id` char(36) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `proposed_by_type` enum('user','agent') NOT NULL,
  `proposed_by_id` varchar(255) DEFAULT NULL,
  `on_behalf_of_user_id` varchar(255) DEFAULT NULL,
  `base_hash` char(64) NOT NULL,
  `base_version` int(11) NOT NULL,
  `mode` enum('replace_all','replace_blocks') NOT NULL,
  `from_block` int(11) DEFAULT NULL,
  `to_block` int(11) DEFAULT NULL,
  `proposed_md` longtext NOT NULL,
  `summary` varchar(500) DEFAULT NULL,
  `status` enum('open','accepted','rejected','stale') NOT NULL DEFAULT 'open',
  `resolved_by` varchar(255) DEFAULT NULL,
  `resolved_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `doc_suggestions_doc_idx` (`workspace_id`,`doc_id`,`status`,`created_at`),
  KEY `fk_doc_suggestions_doc` (`doc_id`),
  CONSTRAINT `fk_doc_suggestions_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_versions` (
  `id` char(36) NOT NULL,
  `doc_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `version` int(11) NOT NULL,
  `kind` enum('auto','manual','before_restore','before_suggestion') NOT NULL DEFAULT 'auto',
  `title` varchar(255) NOT NULL DEFAULT '',
  `content_json` longtext NOT NULL,
  `content_md` longtext NOT NULL,
  `content_hash` char(64) NOT NULL,
  `created_by_type` enum('user','agent','system') NOT NULL DEFAULT 'user',
  `created_by` varchar(255) DEFAULT NULL,
  `summary` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `doc_versions_doc_idx` (`workspace_id`,`doc_id`,`created_at`),
  KEY `fk_doc_versions_doc` (`doc_id`),
  CONSTRAINT `fk_doc_versions_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_yjs_snapshots` (
  `doc_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `state` longblob NOT NULL,
  `last_compacted_id` bigint(20) unsigned NOT NULL DEFAULT 0,
  `byte_size` int(11) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`doc_id`),
  KEY `doc_yjs_snapshots_ws_idx` (`workspace_id`),
  CONSTRAINT `fk_doc_yjs_snapshots_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_yjs_state` (
  `doc_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `state` longblob NOT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`doc_id`),
  KEY `doc_yjs_state_ws_idx` (`workspace_id`),
  CONSTRAINT `fk_doc_yjs_state_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `doc_yjs_updates` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `doc_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `update_data` longblob NOT NULL,
  `byte_size` int(11) NOT NULL,
  `actor_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `doc_yjs_updates_doc_idx` (`workspace_id`,`doc_id`,`id`),
  KEY `fk_doc_yjs_updates_doc` (`doc_id`),
  CONSTRAINT `fk_doc_yjs_updates_doc` FOREIGN KEY (`doc_id`) REFERENCES `docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `docs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `folder_id` char(36) DEFAULT NULL,
  `title` varchar(255) NOT NULL DEFAULT '',
  `icon` varchar(16) DEFAULT NULL,
  `content_json` longtext NOT NULL,
  `content_md` longtext NOT NULL,
  `content_hash` char(64) NOT NULL,
  `version` int(11) NOT NULL DEFAULT 1,
  `created_by` varchar(255) NOT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `visibility` enum('workspace','private') NOT NULL DEFAULT 'workspace',
  `agent_visible` tinyint(1) NOT NULL DEFAULT 1,
  `position` int(11) NOT NULL DEFAULT 0,
  `last_version_at` datetime(3) DEFAULT NULL,
  `archived_at` datetime(3) DEFAULT NULL,
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `live_hash` char(64) DEFAULT NULL,
  `live_active_until` datetime(3) DEFAULT NULL,
  `doc_role` enum('sop','ai_instructions','playbook','script','policy','faq','pricing','icp','brand_voice','reference') DEFAULT NULL,
  `knowledge_visibility` enum('internal','shareable') NOT NULL DEFAULT 'internal',
  PRIMARY KEY (`id`),
  KEY `docs_tree_idx` (`workspace_id`,`deleted_at`,`folder_id`,`position`),
  KEY `docs_recent_idx` (`workspace_id`,`deleted_at`,`updated_at`),
  CONSTRAINT `chk_docs_content_json` CHECK (json_valid(`content_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_account_deliverability` (
  `email_account_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `autopaused_at` datetime(3) DEFAULT NULL,
  `autopause_reason` varchar(500) DEFAULT NULL,
  `autopause_rate` decimal(6,4) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`email_account_id`),
  KEY `email_account_deliverability_ws_idx` (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_accounts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `provider` varchar(50) NOT NULL,
  `email_address` varchar(255) NOT NULL,
  `smtp_host` varchar(255) DEFAULT NULL,
  `smtp_port` int(11) DEFAULT NULL,
  `smtp_secure` tinyint(1) DEFAULT 1,
  `smtp_user` varchar(255) DEFAULT NULL,
  `smtp_pass_encrypted` varchar(1000) DEFAULT NULL,
  `imap_host` varchar(255) DEFAULT NULL,
  `imap_port` int(11) DEFAULT NULL,
  `imap_secure` tinyint(1) DEFAULT 1,
  `daily_limit` bigint(20) DEFAULT 50,
  `warmup_enabled` tinyint(1) DEFAULT 0,
  `warmup_status` varchar(50) DEFAULT 'not_started',
  `warmup_started_at` datetime(3) DEFAULT NULL,
  `warmup_completed_at` datetime(3) DEFAULT NULL,
  `warmup_schedule` varchar(255) DEFAULT NULL,
  `sent_today` bigint(20) DEFAULT 0,
  `last_sent_at` datetime(3) DEFAULT NULL,
  `status` varchar(50) DEFAULT 'active',
  `last_sync_at` datetime(3) DEFAULT NULL,
  `error_message` varchar(1000) DEFAULT NULL,
  `settings_json` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_accounts_workspace_id_idx` (`workspace_id`),
  KEY `email_accounts_user_id_idx` (`user_id`),
  KEY `email_accounts_provider_idx` (`provider`),
  KEY `email_accounts_email_address_idx` (`email_address`),
  KEY `email_accounts_status_idx` (`status`),
  KEY `email_accounts_workspace_status_idx` (`workspace_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_attachments` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `message_id` char(36) NOT NULL,
  `thread_id` char(36) NOT NULL,
  `name` varchar(255) NOT NULL,
  `mime` varchar(127) DEFAULT NULL,
  `size_bytes` bigint(20) unsigned NOT NULL DEFAULT 0,
  `content_id` varchar(255) DEFAULT NULL,
  `is_inline` tinyint(1) NOT NULL DEFAULT 0,
  `provider_ref` varchar(255) DEFAULT NULL,
  `file_id` char(36) DEFAULT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'provider',
  `blocked_reason` varchar(32) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `email_attachments_message_idx` (`workspace_id`,`message_id`),
  KEY `email_attachments_thread_idx` (`workspace_id`,`thread_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_blacklist` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_address` varchar(255) NOT NULL,
  `reason` varchar(500) DEFAULT NULL,
  `added_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_blacklist_workspace_id_idx` (`workspace_id`),
  KEY `email_blacklist_email_address_idx` (`email_address`),
  KEY `email_blacklist_workspace_email_idx` (`workspace_id`,`email_address`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_bounces` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` varchar(255) NOT NULL,
  `recipient_norm` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `bounce_type` varchar(16) NOT NULL,
  `source` varchar(16) NOT NULL,
  `source_ref` varchar(191) NOT NULL,
  `smtp_code` varchar(8) DEFAULT NULL,
  `enhanced_code` varchar(12) DEFAULT NULL,
  `diagnostic` varchar(500) DEFAULT NULL,
  `lead_id` varchar(255) DEFAULT NULL,
  `message_id` varchar(255) DEFAULT NULL,
  `occurred_at` datetime(3) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_bounces_source_uq` (`workspace_id`,`source`,`source_ref`),
  KEY `email_bounces_account_idx` (`workspace_id`,`email_account_id`,`bounce_type`,`occurred_at`),
  KEY `email_bounces_recipient_idx` (`workspace_id`,`recipient_norm`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_campaigns` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) NOT NULL,
  `email_account_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `status` varchar(50) DEFAULT 'draft',
  `subject` varchar(500) DEFAULT NULL,
  `body` text DEFAULT NULL,
  `template_id` varchar(255) DEFAULT NULL,
  `delay_days` bigint(20) DEFAULT 0,
  `delay_hours` bigint(20) DEFAULT 24,
  `follow_up_1_enabled` tinyint(1) DEFAULT 0,
  `follow_up_1_subject` varchar(500) DEFAULT NULL,
  `follow_up_1_body` text DEFAULT NULL,
  `follow_up_1_delay_days` bigint(20) DEFAULT 3,
  `follow_up_2_enabled` tinyint(1) DEFAULT 0,
  `follow_up_2_subject` varchar(500) DEFAULT NULL,
  `follow_up_2_body` text DEFAULT NULL,
  `follow_up_2_delay_days` bigint(20) DEFAULT 7,
  `follow_up_messages` text DEFAULT NULL,
  `total_recipients` bigint(20) DEFAULT 0,
  `emails_sent` bigint(20) DEFAULT 0,
  `emails_delivered` bigint(20) DEFAULT 0,
  `emails_opened` bigint(20) DEFAULT 0,
  `emails_clicked` bigint(20) DEFAULT 0,
  `emails_replied` bigint(20) DEFAULT 0,
  `emails_bounced` bigint(20) DEFAULT 0,
  `emails_failed` bigint(20) DEFAULT 0,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_campaigns_workspace_id_idx` (`workspace_id`),
  KEY `email_campaigns_campaign_id_idx` (`campaign_id`),
  KEY `email_campaigns_email_account_id_idx` (`email_account_id`),
  KEY `email_campaigns_status_idx` (`status`),
  KEY `email_campaigns_user_id_idx` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_drafts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `email_account_id` char(36) NOT NULL,
  `thread_id` char(36) DEFAULT NULL,
  `kind` varchar(8) NOT NULL DEFAULT 'compose',
  `to_json` text DEFAULT NULL,
  `cc_json` text DEFAULT NULL,
  `bcc_json` text DEFAULT NULL,
  `subject` varchar(500) DEFAULT NULL,
  `body_text` mediumtext DEFAULT NULL,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_drafts_thread_uq` (`workspace_id`,`user_id`,`thread_id`,`kind`),
  KEY `email_drafts_user_idx` (`workspace_id`,`user_id`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_events` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) DEFAULT NULL,
  `enrollment_id` varchar(255) DEFAULT NULL,
  `message_id` varchar(255) DEFAULT NULL,
  `event_type` varchar(50) NOT NULL,
  `timestamp` datetime(3) NOT NULL,
  `metadata` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_events_workspace_id_idx` (`workspace_id`),
  KEY `email_events_email_account_id_idx` (`email_account_id`),
  KEY `email_events_lead_id_idx` (`lead_id`),
  KEY `email_events_enrollment_id_idx` (`enrollment_id`),
  KEY `email_events_message_id_idx` (`message_id`),
  KEY `email_events_event_type_idx` (`event_type`),
  KEY `email_events_timestamp_idx` (`timestamp`),
  KEY `email_events_email_account_event_type_idx` (`email_account_id`,`event_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_inbox_accounts` (
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` char(36) NOT NULL,
  `kind` varchar(16) NOT NULL DEFAULT 'imap',
  `shared` tinyint(1) NOT NULL DEFAULT 0,
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `scope` varchar(16) NOT NULL DEFAULT 'all',
  `external_account_id` varchar(255) DEFAULT NULL,
  `sync_cursor` varchar(500) DEFAULT NULL,
  `last_synced_at` datetime(3) DEFAULT NULL,
  `last_error` varchar(500) DEFAULT NULL,
  `sync_lock_until` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`email_account_id`),
  KEY `email_inbox_accounts_external_idx` (`external_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_message_refs` (
  `message_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` char(36) NOT NULL,
  `ref_key` varchar(255) NOT NULL,
  PRIMARY KEY (`message_id`,`ref_key`),
  KEY `email_message_refs_ref_idx` (`workspace_id`,`email_account_id`,`ref_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_messages` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` char(36) NOT NULL,
  `thread_id` char(36) NOT NULL,
  `msg_key` varchar(255) NOT NULL,
  `message_header` varchar(998) DEFAULT NULL,
  `provider_id` varchar(255) DEFAULT NULL,
  `direction` varchar(4) NOT NULL,
  `from_address` varchar(255) NOT NULL DEFAULT '',
  `from_name` varchar(255) DEFAULT NULL,
  `to_json` text DEFAULT NULL,
  `cc_json` text DEFAULT NULL,
  `bcc_json` text DEFAULT NULL,
  `subject` varchar(500) DEFAULT NULL,
  `snippet` varchar(500) DEFAULT NULL,
  `body_text` mediumtext DEFAULT NULL,
  `body_html` mediumtext DEFAULT NULL,
  `remote_images` int(10) unsigned NOT NULL DEFAULT 0,
  `trackers_removed` int(10) unsigned NOT NULL DEFAULT 0,
  `in_reply_to_key` varchar(255) DEFAULT NULL,
  `sent_at` datetime(3) NOT NULL,
  `source` varchar(16) NOT NULL DEFAULT 'imap',
  `sent_by_user_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_messages_key_uq` (`workspace_id`,`email_account_id`,`msg_key`),
  KEY `email_messages_thread_idx` (`workspace_id`,`thread_id`,`sent_at`),
  KEY `email_messages_provider_idx` (`workspace_id`,`email_account_id`,`provider_id`),
  KEY `email_messages_in_reply_idx` (`workspace_id`,`email_account_id`,`in_reply_to_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_outbox` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `email_account_id` char(36) NOT NULL,
  `thread_id` char(36) DEFAULT NULL,
  `draft_id` char(36) DEFAULT NULL,
  `kind` varchar(8) NOT NULL DEFAULT 'compose',
  `to_json` text NOT NULL,
  `cc_json` text DEFAULT NULL,
  `bcc_json` text DEFAULT NULL,
  `subject` varchar(500) NOT NULL DEFAULT '',
  `body_text` mediumtext NOT NULL,
  `in_reply_to_key` varchar(255) DEFAULT NULL,
  `references_json` text DEFAULT NULL,
  `header_id` varchar(255) NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'queued',
  `reason` varchar(48) DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `attempts` int(10) unsigned NOT NULL DEFAULT 0,
  `send_after` datetime(3) NOT NULL,
  `claimed_at` datetime(3) DEFAULT NULL,
  `sent_at` datetime(3) DEFAULT NULL,
  `sent_message_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `attachments_json` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_outbox_due_idx` (`status`,`send_after`),
  KEY `email_outbox_user_idx` (`workspace_id`,`user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_participants` (
  `thread_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `address` varchar(255) NOT NULL,
  `name` varchar(255) DEFAULT NULL,
  `is_self` tinyint(1) NOT NULL DEFAULT 0,
  `last_role` varchar(8) NOT NULL DEFAULT 'from',
  PRIMARY KEY (`thread_id`,`address`),
  KEY `email_participants_address_idx` (`workspace_id`,`address`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_replies` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) DEFAULT NULL,
  `enrollment_id` varchar(255) DEFAULT NULL,
  `thread_id` varchar(255) DEFAULT NULL,
  `message_id` varchar(255) DEFAULT NULL,
  `from_address` varchar(255) NOT NULL,
  `to_address` varchar(255) NOT NULL,
  `subject` varchar(500) DEFAULT NULL,
  `snippet` varchar(1000) DEFAULT NULL,
  `body_text` text DEFAULT NULL,
  `body_html` text DEFAULT NULL,
  `is_read` tinyint(1) DEFAULT 0,
  `is_processed` tinyint(1) DEFAULT 0,
  `is_outgoing` tinyint(1) DEFAULT 0,
  `received_at` datetime(3) NOT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_replies_workspace_id_idx` (`workspace_id`),
  KEY `email_replies_email_account_id_idx` (`email_account_id`),
  KEY `email_replies_lead_id_idx` (`lead_id`),
  KEY `email_replies_enrollment_id_idx` (`enrollment_id`),
  KEY `email_replies_thread_id_idx` (`thread_id`),
  KEY `email_replies_message_id_idx` (`message_id`),
  KEY `email_replies_is_processed_idx` (`is_processed`),
  KEY `email_replies_received_at_idx` (`received_at`),
  KEY `email_replies_email_account_processed_idx` (`email_account_id`,`is_processed`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_sequence_enrollments` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) NOT NULL,
  `email_account_id` varchar(255) NOT NULL,
  `email_address` varchar(255) NOT NULL,
  `thread_id` varchar(255) DEFAULT NULL,
  `sequence_step` bigint(20) DEFAULT 0,
  `status` varchar(50) DEFAULT 'pending',
  `scheduled_for` datetime(3) DEFAULT NULL,
  `sent_at` datetime(3) DEFAULT NULL,
  `delivered_at` datetime(3) DEFAULT NULL,
  `opened_at` datetime(3) DEFAULT NULL,
  `clicked_at` datetime(3) DEFAULT NULL,
  `replied_at` datetime(3) DEFAULT NULL,
  `bounced_at` datetime(3) DEFAULT NULL,
  `failed_at` datetime(3) DEFAULT NULL,
  `follow_up_1_sent_at` datetime(3) DEFAULT NULL,
  `follow_up_2_sent_at` datetime(3) DEFAULT NULL,
  `error_message` varchar(1000) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_sequence_enrollments_workspace_id_idx` (`workspace_id`),
  KEY `email_sequence_enrollments_lead_id_idx` (`lead_id`),
  KEY `email_sequence_enrollments_campaign_id_idx` (`campaign_id`),
  KEY `email_sequence_enrollments_email_account_id_idx` (`email_account_id`),
  KEY `email_sequence_enrollments_thread_id_idx` (`thread_id`),
  KEY `email_sequence_enrollments_status_idx` (`status`),
  KEY `email_sequence_enrollments_scheduled_for_idx` (`scheduled_for`),
  KEY `email_sequence_enrollments_email_address_idx` (`email_address`),
  KEY `email_sequence_enrollments_status_scheduled_idx` (`status`,`scheduled_for`),
  KEY `email_sequence_enrollments_lead_email_account_status_idx` (`lead_id`,`email_account_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_templates` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `subject` varchar(500) DEFAULT NULL,
  `body` text NOT NULL,
  `is_default` tinyint(1) DEFAULT 0,
  `usage_count` bigint(20) DEFAULT 0,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_templates_workspace_id_idx` (`workspace_id`),
  KEY `email_templates_user_id_idx` (`user_id`),
  KEY `email_templates_is_default_idx` (`is_default`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_thread_user_state` (
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `thread_id` char(36) NOT NULL,
  `read_at` datetime(3) DEFAULT NULL,
  `force_unread` tinyint(1) NOT NULL DEFAULT 0,
  `starred` tinyint(1) NOT NULL DEFAULT 0,
  `archived_at` datetime(3) DEFAULT NULL,
  `snoozed_until` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`user_id`,`thread_id`),
  KEY `email_thread_user_state_thread_idx` (`thread_id`),
  KEY `email_thread_user_state_star_idx` (`workspace_id`,`user_id`,`starred`),
  KEY `email_thread_user_state_snooze_idx` (`workspace_id`,`user_id`,`snoozed_until`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_threads` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `email_account_id` char(36) NOT NULL,
  `thread_key` varchar(255) NOT NULL,
  `subject` varchar(500) DEFAULT NULL,
  `snippet` varchar(500) DEFAULT NULL,
  `participants_json` text DEFAULT NULL,
  `message_count` int(10) unsigned NOT NULL DEFAULT 0,
  `first_message_at` datetime(3) DEFAULT NULL,
  `last_message_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_inbound_at` datetime(3) DEFAULT NULL,
  `last_outbound_at` datetime(3) DEFAULT NULL,
  `has_attachments` tinyint(1) NOT NULL DEFAULT 0,
  `person_id` char(36) DEFAULT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `link_source` varchar(16) DEFAULT NULL,
  `linked_by_user_id` varchar(255) DEFAULT NULL,
  `assignee_user_id` varchar(255) DEFAULT NULL,
  `assigned_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_threads_key_uq` (`workspace_id`,`email_account_id`,`thread_key`),
  KEY `email_threads_recent_idx` (`workspace_id`,`last_message_at`),
  KEY `email_threads_account_idx` (`workspace_id`,`email_account_id`,`last_message_at`),
  KEY `email_threads_assignee_idx` (`workspace_id`,`assignee_user_id`,`last_message_at`),
  KEY `email_threads_lead_idx` (`workspace_id`,`lead_id`),
  KEY `email_threads_person_idx` (`workspace_id`,`person_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `entity_links` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `from_type` varchar(32) NOT NULL,
  `from_id` varchar(128) NOT NULL,
  `to_type` varchar(32) NOT NULL,
  `to_id` varchar(128) NOT NULL,
  `kind` enum('mention','association','property','attachment') NOT NULL,
  `source_ref` varchar(255) DEFAULT NULL,
  `created_by_type` enum('user','agent','system') NOT NULL DEFAULT 'user',
  `created_by_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `entity_links_edge_uq` (`workspace_id`,`from_type`,`from_id`,`to_type`,`to_id`,`kind`),
  KEY `entity_links_backlinks_idx` (`workspace_id`,`to_type`,`to_id`,`kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `entity_tags` (
  `workspace_id` varchar(255) NOT NULL,
  `tag_id` char(36) NOT NULL,
  `object_type` enum('person','company','deal') NOT NULL,
  `object_id` char(36) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`tag_id`,`object_type`,`object_id`),
  KEY `entity_tags_object_idx` (`workspace_id`,`object_type`,`object_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `error_events` (
  `fingerprint` char(40) NOT NULL,
  `source` varchar(12) NOT NULL,
  `method` varchar(8) DEFAULT NULL,
  `route` varchar(160) DEFAULT NULL,
  `name` varchar(80) DEFAULT NULL,
  `message` varchar(500) DEFAULT NULL,
  `stack` text DEFAULT NULL,
  `status_code` smallint(6) DEFAULT NULL,
  `occurrences` int(11) NOT NULL DEFAULT 1,
  `first_seen` datetime(3) NOT NULL,
  `last_seen` datetime(3) NOT NULL,
  `last_user_id` varchar(64) DEFAULT NULL,
  `last_workspace_id` varchar(64) DEFAULT NULL,
  `last_request_id` varchar(64) DEFAULT NULL,
  `state` varchar(10) NOT NULL DEFAULT 'open',
  `note` varchar(300) DEFAULT NULL,
  `state_changed_by` varchar(64) DEFAULT NULL,
  `state_changed_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`fingerprint`),
  KEY `idx_error_events_state` (`state`,`last_seen`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `experiment_arms` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `experiment_id` char(36) NOT NULL,
  `label` char(1) NOT NULL,
  `template_id` char(36) DEFAULT NULL,
  `template_version` int(10) unsigned DEFAULT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `baseline_json` text DEFAULT NULL,
  `assigned_by` varchar(255) DEFAULT NULL,
  `assigned_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `experiment_arms_label_uq` (`workspace_id`,`experiment_id`,`label`),
  KEY `experiment_arms_campaign_idx` (`workspace_id`,`campaign_id`),
  KEY `fk_experiment_arms_exp` (`experiment_id`),
  CONSTRAINT `fk_experiment_arms_exp` FOREIGN KEY (`experiment_id`) REFERENCES `experiments` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `experiments` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(160) NOT NULL,
  `hypothesis` varchar(500) DEFAULT NULL,
  `template_id` char(36) NOT NULL,
  `variant_text` text NOT NULL,
  `variant_template_id` char(36) DEFAULT NULL,
  `metric` enum('reply_rate','acceptance_rate') NOT NULL,
  `split_rule` varchar(40) NOT NULL DEFAULT 'two_campaigns',
  `min_sample` int(10) unsigned NOT NULL DEFAULT 100,
  `stop_rule` enum('min_sample','manual') NOT NULL DEFAULT 'min_sample',
  `status` enum('proposed','ready','running','concluded','stopped','dismissed') NOT NULL DEFAULT 'proposed',
  `source` enum('manual','agent','learning') NOT NULL DEFAULT 'manual',
  `ai_created` tinyint(1) NOT NULL DEFAULT 0,
  `result_json` text DEFAULT NULL,
  `adoption_proposal_id` char(36) DEFAULT NULL,
  `created_by` varchar(255) NOT NULL,
  `started_at` datetime(3) DEFAULT NULL,
  `concluded_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `experiments_list_idx` (`workspace_id`,`status`,`created_at`),
  KEY `experiments_tpl_idx` (`workspace_id`,`template_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `extension_device_scopes` (
  `device_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `scopes` varchar(100) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`device_id`),
  KEY `extension_device_scopes_ws_user` (`workspace_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `extension_linkedin_pending` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `device_id` char(36) NOT NULL,
  `unipile_account_id` varchar(255) NOT NULL,
  `mode` varchar(16) NOT NULL,
  `target_account_row_id` char(36) DEFAULT NULL,
  `checkpoint_type` varchar(40) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `expires_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `extension_linkedin_pending_ws_user` (`workspace_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `extension_page_saves` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `device_id` char(36) NOT NULL,
  `page_kind` varchar(32) NOT NULL,
  `page_url` varchar(2000) NOT NULL,
  `lead_sheet_id` varchar(255) DEFAULT NULL,
  `result` varchar(40) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `extension_page_saves_ws_created` (`workspace_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `feed_activity` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `settings_id` varchar(255) NOT NULL,
  `linkedin_account_id` varchar(255) NOT NULL,
  `occurred_at` datetime(3) NOT NULL,
  `last_seen_at` datetime(3) NOT NULL,
  `outcome` varchar(16) NOT NULL,
  `reason_code` varchar(64) DEFAULT NULL,
  `repeat_count` int(10) unsigned NOT NULL DEFAULT 1,
  `post_urn` varchar(255) DEFAULT NULL,
  `post_url` varchar(1000) DEFAULT NULL,
  `post_author` varchar(255) DEFAULT NULL,
  `post_excerpt` varchar(500) DEFAULT NULL,
  `comment_text` text DEFAULT NULL,
  `liked` tinyint(1) NOT NULL DEFAULT 0,
  `error` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `feed_activity_settings_idx` (`workspace_id`,`settings_id`,`occurred_at`),
  KEY `feed_activity_workspace_idx` (`workspace_id`,`occurred_at`),
  KEY `feed_activity_outcome_idx` (`workspace_id`,`outcome`,`occurred_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `feed_automation_settings` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `is_active` tinyint(1) DEFAULT 0,
  `linkedin_account_id` varchar(255) NOT NULL,
  `keywords` text DEFAULT NULL,
  `min_likes` bigint(20) DEFAULT 0,
  `max_likes` bigint(20) DEFAULT NULL,
  `min_comments` bigint(20) DEFAULT 0,
  `max_comments` bigint(20) DEFAULT NULL,
  `daily_interaction_limit` bigint(20) DEFAULT 10,
  `interactions_today` bigint(20) DEFAULT 0,
  `last_run_date` datetime(3) DEFAULT NULL,
  `schedule_timezone` varchar(50) DEFAULT 'UTC',
  `working_hours` text DEFAULT NULL,
  `ai_prompt` text DEFAULT NULL,
  `commented_posts` varchar(10000) DEFAULT NULL,
  `lead_sheet_id` varchar(255) DEFAULT '',
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `last_outcome` varchar(16) DEFAULT NULL,
  `last_reason` varchar(64) DEFAULT NULL,
  `last_checked_at` datetime(3) DEFAULT NULL,
  `tag_author` tinyint(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `feed_automation_settings_workspace_id_idx` (`workspace_id`),
  KEY `feed_automation_settings_linkedin_account_id_idx` (`linkedin_account_id`),
  KEY `feed_automation_settings_is_active_idx` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `feed_post_claims` (
  `workspace_id` varchar(191) NOT NULL,
  `post_key` varchar(191) NOT NULL,
  `settings_id` varchar(64) DEFAULT NULL,
  `claimed_at` datetime(3) NOT NULL,
  PRIMARY KEY (`workspace_id`,`post_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `feed_training_posts` (
  `id` varchar(255) NOT NULL,
  `account_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `post_id` varchar(255) DEFAULT NULL,
  `social_id` varchar(255) DEFAULT NULL,
  `urn` varchar(255) DEFAULT NULL,
  `author_name` varchar(255) DEFAULT NULL,
  `author_id` varchar(255) DEFAULT NULL,
  `profile_url` varchar(1000) DEFAULT NULL,
  `content` text DEFAULT NULL,
  `likes` bigint(20) DEFAULT 0,
  `comments` bigint(20) DEFAULT 0,
  `shares` bigint(20) DEFAULT 0,
  `total_engagement` bigint(20) DEFAULT 0,
  `collected_at` datetime(3) DEFAULT NULL,
  `source` varchar(50) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `feed_training_posts_account_id_idx` (`account_id`),
  KEY `feed_training_posts_post_id_idx` (`post_id`),
  KEY `feed_training_posts_collected_at_idx` (`collected_at`),
  KEY `feed_training_posts_engagement_idx` (`likes`,`comments`,`total_engagement`),
  KEY `feed_training_posts_workspace_idx` (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `file_chunks` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `file_id` char(36) NOT NULL,
  `chunk_index` int(11) NOT NULL,
  `text` text NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `file_chunks_uq` (`file_id`,`chunk_index`),
  KEY `file_chunks_ws_idx` (`workspace_id`,`file_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `file_folders` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `parent_id` char(36) DEFAULT NULL,
  `name` varchar(255) NOT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `file_folders_parent_idx` (`workspace_id`,`parent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `files` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `folder_id` char(36) DEFAULT NULL,
  `name` varchar(255) NOT NULL,
  `mime` varchar(127) NOT NULL,
  `size_bytes` bigint(20) NOT NULL DEFAULT 0,
  `sha256` char(64) NOT NULL,
  `storage_key` varchar(512) NOT NULL,
  `source` enum('upload','email','linkedin_chat','agent','sop') NOT NULL DEFAULT 'upload',
  `source_ref` varchar(255) DEFAULT NULL,
  `lead_id` varchar(255) DEFAULT NULL,
  `uploaded_by` varchar(255) DEFAULT NULL,
  `extracted_text_status` enum('pending','processing','done','failed','unsupported') NOT NULL DEFAULT 'pending',
  `text_chars` int(11) DEFAULT NULL,
  `extract_error` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `deleted_at` datetime(3) DEFAULT NULL,
  `deleted_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `files_folder_idx` (`workspace_id`,`deleted_at`,`folder_id`),
  KEY `files_source_idx` (`workspace_id`,`deleted_at`,`source`),
  KEY `files_sha_idx` (`workspace_id`,`sha256`),
  KEY `files_extract_idx` (`extracted_text_status`,`created_at`),
  KEY `files_deleted_idx` (`deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `follow_up_ai_messages` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `campaign_id` varchar(64) NOT NULL,
  `channel` varchar(16) NOT NULL DEFAULT 'linkedin',
  `step_index` int(11) NOT NULL,
  `mode` enum('ai','fallback') NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'ready',
  `final_subject` varchar(500) DEFAULT NULL,
  `final_text` text NOT NULL,
  `fallback_subject` varchar(500) DEFAULT NULL,
  `fallback_text` text DEFAULT NULL,
  `original_subject` varchar(500) DEFAULT NULL,
  `original_text` text DEFAULT NULL,
  `fallback_reason` varchar(48) DEFAULT NULL,
  `fallback_detail` varchar(500) DEFAULT NULL,
  `doc_refs` longtext DEFAULT NULL CHECK (`doc_refs` is null or json_valid(`doc_refs`)),
  `facts_used` longtext DEFAULT NULL CHECK (`facts_used` is null or json_valid(`facts_used`)),
  `extras_status` varchar(24) DEFAULT NULL,
  `model` varchar(120) DEFAULT NULL,
  `tokens_in` int(11) DEFAULT NULL,
  `tokens_out` int(11) DEFAULT NULL,
  `attempts` int(11) NOT NULL DEFAULT 0,
  `last_error` varchar(255) DEFAULT NULL,
  `next_attempt_at` datetime(3) DEFAULT NULL,
  `lease_until` datetime(3) DEFAULT NULL,
  `review_action` varchar(16) DEFAULT NULL,
  `reviewed_by` varchar(255) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `claimed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `sent_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `follow_up_ai_messages_step_uq` (`lead_id`,`campaign_id`,`channel`,`step_index`),
  KEY `follow_up_ai_messages_campaign_idx` (`workspace_id`,`campaign_id`,`created_at`),
  KEY `follow_up_ai_messages_mode_idx` (`workspace_id`,`mode`,`created_at`),
  KEY `follow_up_ai_messages_status_idx` (`workspace_id`,`campaign_id`,`status`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `fundraising_stage_log` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `stage` varchar(24) NOT NULL,
  `occurred_at` datetime(3) NOT NULL,
  `actor_id` varchar(255) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `recorded_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `frsl_lead_idx` (`workspace_id`,`lead_id`,`stage`),
  KEY `frsl_stage_idx` (`workspace_id`,`stage`,`occurred_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `fundraising_targets` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `fund_id` char(36) NOT NULL,
  `fund_person_id` char(36) DEFAULT NULL,
  `lead_sheet_id` varchar(255) DEFAULT NULL,
  `stage` varchar(24) DEFAULT NULL,
  `stage_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `source` varchar(12) DEFAULT NULL,
  `match_score` tinyint(3) unsigned DEFAULT NULL,
  `match_tier` varchar(8) DEFAULT NULL,
  `match_reasons_json` text DEFAULT NULL,
  `match_confidence` varchar(12) DEFAULT NULL,
  `raise_stage` varchar(12) DEFAULT NULL,
  `pass_reason` varchar(16) DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `warm_intro_asked` tinyint(1) NOT NULL DEFAULT 0,
  `updated_at` datetime(3) DEFAULT NULL,
  `fund_level_key` tinyint(4) GENERATED ALWAYS AS (case when `source` is not null then 1 else NULL end) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `frt_lead_uq` (`workspace_id`,`lead_id`),
  UNIQUE KEY `frt_fund_level_uq` (`workspace_id`,`fund_id`,`fund_level_key`),
  KEY `frt_fund_idx` (`workspace_id`,`fund_id`),
  KEY `frt_sheet_idx` (`workspace_id`,`lead_sheet_id`),
  KEY `frt_ws_created_idx` (`workspace_id`,`created_at`,`id`),
  KEY `frt_ws_source_idx` (`workspace_id`,`source`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `funnel_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `widget_funnel_id` char(36) DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `funnel_versions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `funnel_id` char(36) NOT NULL,
  `version` int(10) unsigned NOT NULL,
  `name` varchar(80) NOT NULL,
  `description` varchar(500) DEFAULT NULL,
  `definition_json` longtext NOT NULL,
  `change_note` varchar(200) DEFAULT NULL,
  `created_by` varchar(255) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `funnel_versions_uq` (`workspace_id`,`funnel_id`,`version`),
  CONSTRAINT `chk_funnel_versions_definition` CHECK (json_valid(`definition_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `funnels` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(80) NOT NULL,
  `description` varchar(500) DEFAULT NULL,
  `definition_json` longtext NOT NULL,
  `visibility` enum('private','workspace') NOT NULL DEFAULT 'private',
  `owner_user_id` varchar(255) NOT NULL,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `archived_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) NOT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `funnels_workspace_list_idx` (`workspace_id`,`archived_at`,`visibility`,`updated_at`),
  KEY `funnels_workspace_owner_idx` (`workspace_id`,`owner_user_id`,`archived_at`),
  CONSTRAINT `chk_funnels_definition` CHECK (json_valid(`definition_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `generated_posts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `user_id` varchar(255) NOT NULL DEFAULT '',
  `trend_id` char(36) DEFAULT NULL,
  `template_id` char(36) DEFAULT NULL,
  `linkedin_account_id` varchar(255) DEFAULT NULL,
  `campaign_id` varchar(255) DEFAULT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'review',
  `scheduled_post_id` char(36) DEFAULT NULL,
  `scheduled_for` datetime(3) DEFAULT NULL,
  `published_at` datetime(3) DEFAULT NULL,
  `rejection_reason` varchar(500) DEFAULT NULL,
  `impressions` int(11) NOT NULL DEFAULT 0,
  `reactions` int(11) NOT NULL DEFAULT 0,
  `comments` int(11) NOT NULL DEFAULT 0,
  `shares` int(11) NOT NULL DEFAULT 0,
  `engagement_synced_at` datetime(3) DEFAULT NULL,
  `content` longtext NOT NULL,
  `content_html` longtext DEFAULT NULL,
  `prompt_used` longtext DEFAULT NULL,
  `post_type` varchar(20) DEFAULT NULL,
  `primary_topic` varchar(255) DEFAULT NULL,
  `secondary_topics` longtext DEFAULT NULL,
  `model_used` varchar(100) DEFAULT NULL,
  `generation_time_ms` int(11) DEFAULT NULL,
  `payload_json` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT current_timestamp(3),
  `updated_at` datetime(3) DEFAULT current_timestamp(3),
  `post_content_config_id` char(36) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `generated_posts_status_idx` (`status`),
  KEY `generated_posts_trend_idx` (`trend_id`),
  KEY `generated_posts_template_idx` (`template_id`),
  KEY `generated_posts_scheduled_idx` (`scheduled_post_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `gst_credit_notes` (
  `id` char(36) NOT NULL,
  `fy` char(5) NOT NULL,
  `seq` int(10) unsigned NOT NULL,
  `credit_note_number` varchar(16) NOT NULL,
  `invoice_id` char(36) NOT NULL,
  `invoice_number` varchar(16) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `razorpay_refund_id` varchar(64) NOT NULL,
  `razorpay_payment_id` varchar(64) NOT NULL,
  `reason` varchar(500) NOT NULL,
  `taxable_paise` bigint(20) NOT NULL,
  `cgst_paise` bigint(20) NOT NULL DEFAULT 0,
  `sgst_paise` bigint(20) NOT NULL DEFAULT 0,
  `igst_paise` bigint(20) NOT NULL DEFAULT 0,
  `total_paise` bigint(20) NOT NULL,
  `issued_at` datetime(3) NOT NULL,
  `emailed_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cn_refund` (`razorpay_refund_id`),
  UNIQUE KEY `uq_cn_fy_seq` (`fy`,`seq`),
  UNIQUE KEY `uq_cn_number` (`credit_note_number`),
  KEY `idx_cn_invoice` (`invoice_id`),
  KEY `idx_cn_user` (`user_id`,`issued_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `gst_invoices` (
  `id` char(36) NOT NULL,
  `fy` char(5) NOT NULL,
  `seq` int(10) unsigned NOT NULL,
  `invoice_number` varchar(16) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `razorpay_payment_id` varchar(64) NOT NULL,
  `razorpay_subscription_id` varchar(64) DEFAULT NULL,
  `kind` varchar(16) NOT NULL,
  `customer_name` varchar(200) NOT NULL,
  `customer_email` varchar(255) DEFAULT NULL,
  `customer_gstin` varchar(15) DEFAULT NULL,
  `customer_state_code` char(2) NOT NULL,
  `customer_address` varchar(500) DEFAULT NULL,
  `description` varchar(500) NOT NULL,
  `sac` varchar(8) NOT NULL,
  `rate_percent` decimal(5,2) NOT NULL,
  `taxable_paise` bigint(20) NOT NULL,
  `cgst_paise` bigint(20) NOT NULL DEFAULT 0,
  `sgst_paise` bigint(20) NOT NULL DEFAULT 0,
  `igst_paise` bigint(20) NOT NULL DEFAULT 0,
  `total_paise` bigint(20) NOT NULL,
  `issued_at` datetime(3) NOT NULL,
  `emailed_at` datetime(3) DEFAULT NULL,
  `supplier_name` varchar(200) DEFAULT NULL,
  `supplier_gstin` varchar(15) DEFAULT NULL,
  `supplier_address` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_gst_payment` (`razorpay_payment_id`),
  UNIQUE KEY `uq_gst_fy_seq` (`fy`,`seq`),
  UNIQUE KEY `uq_gst_number` (`invoice_number`),
  KEY `idx_gst_user` (`user_id`,`issued_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `import_runs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_sheet_id` varchar(255) DEFAULT NULL,
  `source` varchar(40) NOT NULL DEFAULT 'csv',
  `file_name` varchar(255) DEFAULT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'completed',
  `rows_total` int(10) unsigned DEFAULT NULL,
  `created_count` int(10) unsigned DEFAULT NULL,
  `skipped_count` int(10) unsigned DEFAULT NULL,
  `duplicate_count` int(10) unsigned DEFAULT NULL,
  `invalid_count` int(10) unsigned DEFAULT NULL,
  `feeds_running_campaign` tinyint(1) NOT NULL DEFAULT 0,
  `error` varchar(1000) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `import_runs_ws_created_idx` (`workspace_id`,`created_at`),
  KEY `import_runs_ws_sheet_created_idx` (`workspace_id`,`lead_sheet_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `improvement_proposals` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `kind` enum('sop_edit','new_objection_answer','new_faq','playbook_rule_tweak','template_edit','profile_red_line') NOT NULL,
  `fingerprint` char(40) NOT NULL,
  `title` varchar(200) NOT NULL,
  `rationale` varchar(600) DEFAULT NULL,
  `target_type` varchar(24) DEFAULT NULL,
  `target_id` varchar(64) DEFAULT NULL,
  `target_label` varchar(160) DEFAULT NULL,
  `diff_json` mediumtext NOT NULL,
  `signal_ids_json` text NOT NULL,
  `base_hash` varchar(80) DEFAULT NULL,
  `status` enum('proposed','accepted','dismissed','stale') NOT NULL DEFAULT 'proposed',
  `source` enum('weekly','manual','agent','experiment') NOT NULL DEFAULT 'manual',
  `experiment_id` char(36) DEFAULT NULL,
  `model` varchar(64) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `decided_by` varchar(255) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `applied_ref_type` varchar(24) DEFAULT NULL,
  `applied_ref_id` varchar(64) DEFAULT NULL,
  `ledger_action_id` char(36) DEFAULT NULL,
  `note` varchar(300) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `improvement_proposals_list_idx` (`workspace_id`,`status`,`created_at`),
  KEY `improvement_proposals_fp_idx` (`workspace_id`,`fingerprint`,`status`,`decided_at`),
  KEY `improvement_proposals_target_idx` (`workspace_id`,`target_type`,`target_id`,`status`),
  KEY `improvement_proposals_exp_idx` (`workspace_id`,`experiment_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `inbox_conversation_preview` (
  `workspace_id` varchar(255) NOT NULL,
  `conversation_key` varchar(190) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `last_text` varchar(500) NOT NULL DEFAULT '',
  `last_at` datetime(3) NOT NULL,
  `last_from` varchar(8) NOT NULL DEFAULT 'them',
  `last_message_id` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`conversation_key`),
  KEY `inbox_conversation_preview_recent_idx` (`workspace_id`,`last_at`),
  KEY `inbox_conversation_preview_lead_idx` (`workspace_id`,`lead_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `inbox_conversation_state` (
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `conversation_key` varchar(190) NOT NULL,
  `read_at` datetime(3) DEFAULT NULL,
  `force_unread` tinyint(1) NOT NULL DEFAULT 0,
  `archived_at` datetime(3) DEFAULT NULL,
  `snoozed_until` datetime(3) DEFAULT NULL,
  `assigned_to` varchar(255) DEFAULT NULL,
  `pinned` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`user_id`,`conversation_key`),
  KEY `inbox_conversation_state_snooze_idx` (`workspace_id`,`user_id`,`snoozed_until`),
  KEY `inbox_conversation_state_assignee_idx` (`workspace_id`,`assigned_to`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `inbox_conversation_summary` (
  `workspace_id` varchar(255) NOT NULL,
  `conversation_key` varchar(190) NOT NULL,
  `last_message_id` varchar(255) NOT NULL,
  `summary_json` mediumtext NOT NULL,
  `model` varchar(80) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`conversation_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `integration_connections` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `provider` varchar(40) NOT NULL,
  `external_account_id` varchar(190) NOT NULL,
  `display_name` varchar(255) DEFAULT NULL,
  `connected_by_user_id` varchar(255) DEFAULT NULL,
  `scopes` text DEFAULT NULL,
  `access_token_enc` text DEFAULT NULL,
  `refresh_token_enc` text DEFAULT NULL,
  `metadata_enc` text DEFAULT NULL,
  `access_token_expires_at` datetime(3) DEFAULT NULL,
  `refresh_token_expires_at` datetime(3) DEFAULT NULL,
  `status` enum('active','error','needs_reauth','revoked','disconnected') NOT NULL DEFAULT 'active',
  `last_error` varchar(255) DEFAULT NULL,
  `last_error_at` datetime(3) DEFAULT NULL,
  `last_refresh_at` datetime(3) DEFAULT NULL,
  `refresh_error_count` int(10) unsigned NOT NULL DEFAULT 0,
  `next_attempt_at` datetime(3) DEFAULT NULL,
  `next_health_at` datetime(3) DEFAULT NULL,
  `last_health_check_at` datetime(3) DEFAULT NULL,
  `last_health_status` varchar(16) DEFAULT NULL,
  `last_health_message` varchar(255) DEFAULT NULL,
  `health_error_count` int(10) unsigned NOT NULL DEFAULT 0,
  `lock_owner` char(36) DEFAULT NULL,
  `lock_until` datetime(3) DEFAULT NULL,
  `connected_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `revoked_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `integration_connections_account_uq` (`workspace_id`,`provider`,`external_account_id`),
  KEY `integration_connections_status_idx` (`workspace_id`,`status`),
  KEY `integration_connections_sweep_idx` (`status`,`provider`,`access_token_expires_at`),
  KEY `integration_connections_health_idx` (`status`,`provider`,`last_health_check_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `intent_signals` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) DEFAULT NULL,
  `signal_type` varchar(50) NOT NULL,
  `signal_strength` bigint(20) DEFAULT 0,
  `content_snippet` varchar(1000) DEFAULT NULL,
  `source` varchar(50) DEFAULT NULL,
  `detected_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `intent_signals_workspace_id_idx` (`workspace_id`),
  KEY `intent_signals_lead_id_idx` (`lead_id`),
  KEY `intent_signals_campaign_id_idx` (`campaign_id`),
  KEY `intent_signals_signal_type_idx` (`signal_type`),
  KEY `intent_signals_detected_at_idx` (`detected_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `invitation` (
  `id` char(36) NOT NULL,
  `organizationId` char(36) NOT NULL,
  `email` varchar(255) NOT NULL,
  `role` varchar(32) NOT NULL DEFAULT 'member',
  `status` varchar(32) NOT NULL DEFAULT 'pending',
  `expiresAt` datetime(3) NOT NULL,
  `inviterId` varchar(255) NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updatedAt` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `legacy_token` varchar(255) DEFAULT NULL,
  `resent_at` datetime(3) DEFAULT NULL,
  `assign_seat` tinyint(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_inv_org` (`organizationId`),
  KEY `idx_inv_email` (`email`),
  KEY `idx_inv_token` (`legacy_token`),
  KEY `idx_inv_status` (`status`),
  CONSTRAINT `invitation_ibfk_1` FOREIGN KEY (`organizationId`) REFERENCES `organizations` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `job_board_probe` (
  `company_key` varchar(80) NOT NULL,
  `board` varchar(12) NOT NULL,
  `status` varchar(10) NOT NULL,
  `jobs_found` int(11) NOT NULL DEFAULT 0,
  `checked_at` datetime(3) NOT NULL,
  PRIMARY KEY (`company_key`,`board`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `job_roles` (
  `id` char(36) NOT NULL,
  `title` varchar(80) NOT NULL,
  `title_key` varchar(80) NOT NULL,
  `job_family` varchar(60) DEFAULT NULL,
  `source` varchar(12) NOT NULL DEFAULT 'user',
  `status` varchar(10) NOT NULL DEFAULT 'pending',
  `scope_key` varchar(64) NOT NULL DEFAULT '',
  `workspace_id` varchar(64) DEFAULT NULL,
  `submitted_by` varchar(64) DEFAULT NULL,
  `reviewed_by` varchar(64) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `reject_reason` varchar(200) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_job_roles_key_scope` (`title_key`,`scope_key`),
  KEY `idx_job_roles_status_key` (`status`,`title_key`),
  KEY `idx_job_roles_workspace` (`workspace_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `job_runs` (
  `id` char(36) NOT NULL,
  `queue` varchar(60) NOT NULL,
  `job_name` varchar(80) NOT NULL,
  `status` varchar(12) NOT NULL,
  `attempt` smallint(6) NOT NULL DEFAULT 1,
  `duration_ms` int(11) DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `result` text DEFAULT NULL,
  `finished_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_job_runs_job` (`queue`,`job_name`,`finished_at`),
  KEY `idx_job_runs_status` (`status`,`finished_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `job_title_sightings` (
  `title_key` varchar(80) NOT NULL,
  `company_ref` varchar(80) NOT NULL,
  `source` varchar(16) NOT NULL,
  `title` varchar(80) NOT NULL,
  `seen_count` int(11) NOT NULL DEFAULT 1,
  `first_seen` datetime(3) NOT NULL,
  `last_seen` datetime(3) NOT NULL,
  PRIMARY KEY (`title_key`,`company_ref`,`source`),
  KEY `idx_sightings_last_seen` (`last_seen`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `key_phrases` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `message_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) DEFAULT NULL,
  `phrase` varchar(500) NOT NULL,
  `category` varchar(50) NOT NULL,
  `confidence` double DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `key_phrases_workspace_id_idx` (`workspace_id`),
  KEY `key_phrases_message_id_idx` (`message_id`),
  KEY `key_phrases_category_idx` (`category`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_profile_analysis` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `profile_hash` varchar(255) NOT NULL,
  `profile_snapshot` text NOT NULL,
  `posts_data` text DEFAULT NULL,
  `comments_data` text DEFAULT NULL,
  `reactions_given` text DEFAULT NULL,
  `profile_visitors` text DEFAULT NULL,
  `about_text` text DEFAULT NULL,
  `profile_completeness` double DEFAULT 0,
  `profile_source` varchar(50) DEFAULT NULL,
  `profile_captured_at` datetime(3) DEFAULT NULL,
  `career_trajectory` text NOT NULL,
  `pain_points` text NOT NULL,
  `buying_signals` text NOT NULL,
  `personalization_hooks` text NOT NULL,
  `analysis_summary` text DEFAULT NULL,
  `optimal_message_angle` varchar(500) DEFAULT NULL,
  `intent_recommendation` varchar(50) DEFAULT NULL,
  `intent_level` varchar(50) DEFAULT NULL,
  `recommended_action_type` varchar(50) DEFAULT NULL,
  `recommended_timing` varchar(255) DEFAULT NULL,
  `sequence_suggestions` text DEFAULT NULL,
  `analysis_tokens_used` bigint(20) DEFAULT 0,
  `model_version` varchar(50) DEFAULT '1.0',
  `analyzed_at` datetime(3) DEFAULT NULL,
  `data_freshness` varchar(50) DEFAULT 'fresh',
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `analysis_data` longtext DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `lead_profile_analysis_workspace_id_idx` (`workspace_id`),
  KEY `lead_profile_analysis_lead_id_idx` (`lead_id`),
  KEY `lead_profile_analysis_analyzed_at_idx` (`analyzed_at`),
  KEY `lead_profile_analysis_data_freshness_idx` (`data_freshness`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_profile_extras` (
  `lead_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `profile_id` varchar(255) DEFAULT NULL,
  `about_text` text DEFAULT NULL,
  `posts_json` longtext DEFAULT NULL CHECK (`posts_json` is null or json_valid(`posts_json`)),
  `source` varchar(32) NOT NULL DEFAULT 'unipile',
  `profile_status` varchar(16) DEFAULT NULL,
  `posts_status` varchar(16) DEFAULT NULL,
  `fetched_at` datetime(3) DEFAULT NULL,
  `attempted_at` datetime(3) DEFAULT NULL,
  `next_try_at` datetime(3) DEFAULT NULL,
  `last_error` varchar(120) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`lead_id`),
  KEY `lead_profile_extras_workspace_idx` (`workspace_id`,`fetched_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_recommendations` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) DEFAULT NULL,
  `recommendation_type` varchar(50) NOT NULL,
  `recommended_action` text NOT NULL,
  `confidence` double DEFAULT 0,
  `reasoning` text DEFAULT NULL,
  `applied_at` datetime(3) DEFAULT NULL,
  `applied` tinyint(1) DEFAULT 0,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `lead_recommendations_workspace_id_idx` (`workspace_id`),
  KEY `lead_recommendations_lead_id_idx` (`lead_id`),
  KEY `lead_recommendations_campaign_id_idx` (`campaign_id`),
  KEY `lead_recommendations_type_idx` (`recommendation_type`),
  KEY `lead_recommendations_applied_idx` (`applied`),
  KEY `lead_recommendations_created_at_idx` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_score_history` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `previous_score` bigint(20) DEFAULT NULL,
  `new_score` bigint(20) DEFAULT NULL,
  `change_reason` varchar(2000) DEFAULT NULL,
  `scored_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `lead_score_history_workspace_id_idx` (`workspace_id`),
  KEY `lead_score_history_lead_id_idx` (`lead_id`),
  KEY `lead_score_history_lead_scored_at_idx` (`lead_id`,`scored_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_scores` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `profile_score` bigint(20) DEFAULT 0,
  `engagement_score` bigint(20) DEFAULT 0,
  `activity_score` bigint(20) DEFAULT 0,
  `intent_score` bigint(20) DEFAULT 0,
  `total_score` bigint(20) DEFAULT 0,
  `score_grade` varchar(50) DEFAULT 'cold',
  `last_scored_at` datetime(3) DEFAULT NULL,
  `ml_intent_level` varchar(50) DEFAULT NULL,
  `primary_signal` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `lead_id_unique_idx` (`lead_id`),
  KEY `lead_scores_workspace_id_idx` (`workspace_id`),
  KEY `lead_scores_workspace_total_score_idx` (`workspace_id`,`total_score`),
  KEY `lead_scores_workspace_grade_total_score_idx` (`workspace_id`,`score_grade`,`total_score`),
  KEY `lead_scores_workspace_last_scored_idx` (`workspace_id`,`last_scored_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_sheets` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `type` varchar(50) DEFAULT NULL,
  `search_url` varchar(2000) DEFAULT NULL,
  `source_post_id` varchar(255) DEFAULT NULL,
  `linkedin_account_ids` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT '[]' CHECK (json_valid(`linkedin_account_ids`)),
  `source_type` varchar(50) DEFAULT NULL,
  `linkedin_account_id` varchar(255) DEFAULT NULL,
  `lead_count` bigint(20) DEFAULT 0,
  `keywords` text DEFAULT NULL,
  `selected_filters` text DEFAULT NULL,
  `post_url` varchar(2000) DEFAULT NULL,
  `sales_nav_url` varchar(2000) DEFAULT NULL,
  `sales_nav_filters` text DEFAULT NULL,
  `urls` text DEFAULT NULL,
  `import_status` varchar(50) DEFAULT 'idle',
  `import_progress` bigint(20) DEFAULT 0,
  `import_target_count` bigint(20) DEFAULT NULL,
  `import_last_error` varchar(2000) DEFAULT NULL,
  `leads_at_start_of_import_job` bigint(20) DEFAULT NULL,
  `import_last_updated` datetime(3) DEFAULT NULL,
  `daily_metrics` text DEFAULT NULL,
  `last_updated` datetime(3) DEFAULT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `icp_config` longtext DEFAULT NULL,
  `icp_run_state` varchar(12) DEFAULT NULL,
  `icp_run_started_at` datetime(3) DEFAULT NULL,
  `icp_last_run_at` datetime(3) DEFAULT NULL,
  `icp_last_run_stats` longtext DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `lead_sheets_workspace_idx` (`workspace_id`),
  KEY `lead_sheets_type_idx` (`type`),
  KEY `lead_sheets_linkedin_account_id_idx` (`linkedin_account_id`),
  KEY `lead_sheets_source_type_idx` (`source_type`),
  KEY `lead_sheets_import_status_idx` (`import_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `lead_stage_events` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) NOT NULL,
  `person_id` char(36) DEFAULT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `lead_sheet_id` varchar(255) DEFAULT NULL,
  `account_id` varchar(255) DEFAULT NULL,
  `stage` varchar(32) NOT NULL,
  `occurred_at` datetime(3) NOT NULL,
  `quality` enum('exact','bound','inferred') NOT NULL DEFAULT 'exact',
  `actor_type` enum('system','bot','human','contact') NOT NULL DEFAULT 'system',
  `actor_id` varchar(255) DEFAULT NULL,
  `step_ref` varchar(48) DEFAULT NULL,
  `payload_json` longtext DEFAULT NULL,
  `source` varchar(32) NOT NULL,
  `idempotency_key` varchar(191) NOT NULL,
  `recorded_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `lse_idem_uq` (`workspace_id`,`idempotency_key`),
  KEY `lse_lead_stage_idx` (`workspace_id`,`lead_id`,`stage`,`quality`),
  KEY `lse_stage_time_idx` (`workspace_id`,`stage`,`quality`,`occurred_at`,`lead_id`),
  KEY `lse_campaign_stage_idx` (`workspace_id`,`campaign_id`,`stage`,`occurred_at`),
  CONSTRAINT `chk_lse_payload` CHECK (`payload_json` is null or json_valid(`payload_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `leads` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) DEFAULT NULL,
  `lead_sheet_id` varchar(255) NOT NULL,
  `profile_id` varchar(255) NOT NULL,
  `invitation_id` varchar(255) DEFAULT NULL,
  `invitation_shared_secret` varchar(500) DEFAULT NULL,
  `name` varchar(255) NOT NULL,
  `first_name` varchar(255) DEFAULT NULL,
  `last_name` varchar(255) DEFAULT NULL,
  `member_urn` varchar(255) DEFAULT NULL,
  `profile_url` varchar(1000) DEFAULT NULL,
  `profile_picture_url` varchar(1000) DEFAULT NULL,
  `location` varchar(255) DEFAULT NULL,
  `headline` varchar(500) DEFAULT NULL,
  `occupation` varchar(500) DEFAULT NULL,
  `current_company` varchar(500) DEFAULT NULL,
  `time_at_current_company` varchar(100) DEFAULT NULL,
  `shared_connections_count` bigint(20) DEFAULT 0,
  `email` varchar(255) DEFAULT NULL,
  `industry` varchar(255) DEFAULT NULL,
  `experience` text DEFAULT NULL,
  `skills` text DEFAULT NULL,
  `education` text DEFAULT NULL,
  `status` varchar(50) DEFAULT 'pending',
  `profile_viewed_date` datetime(3) DEFAULT NULL,
  `last_viewed_at` datetime(3) DEFAULT NULL,
  `is_open_profile` tinyint(1) DEFAULT 0,
  `sent_date` datetime(3) DEFAULT NULL,
  `response_date` datetime(3) DEFAULT NULL,
  `accepted_date` datetime(3) DEFAULT NULL,
  `last_follow_up_date` datetime(3) DEFAULT NULL,
  `sent_follow_up_indexes` text DEFAULT NULL,
  `email_follow_up_indexes` text DEFAULT NULL,
  `follow_up_log` text DEFAULT NULL,
  `withdraw_after_days` bigint(20) DEFAULT 7,
  `chat_id` varchar(255) DEFAULT NULL,
  `has_connection_note` tinyint(1) DEFAULT 0,
  `skill_endorsed` tinyint(1) DEFAULT 0,
  `post_reacted` tinyint(1) DEFAULT 0,
  `process_step` varchar(50) DEFAULT NULL,
  `automation_completed` tinyint(1) DEFAULT 0,
  `flow_execution_state` text DEFAULT NULL,
  `conversation_state` text DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `connection_status` varchar(50) DEFAULT NULL,
  `scheduled_for` datetime(3) DEFAULT NULL,
  `error_message` varchar(2000) DEFAULT NULL,
  `comment_id` varchar(255) DEFAULT NULL,
  `second_reply_sent` tinyint(1) DEFAULT 0,
  `workflow_id` varchar(255) DEFAULT NULL,
  `workflow_run_id` varchar(255) DEFAULT NULL,
  `last_node_executed` varchar(255) DEFAULT NULL,
  `current_node_id` varchar(255) DEFAULT NULL,
  `node_delay_until` varchar(255) DEFAULT NULL,
  `assigned_account_id` varchar(255) DEFAULT NULL,
  `assigned_at` datetime(3) DEFAULT NULL,
  `reassigned_at` datetime(3) DEFAULT NULL,
  `reassigned_from_account_id` varchar(255) DEFAULT NULL,
  `inbox_type` varchar(50) DEFAULT NULL,
  `inmail_sent_date` datetime(3) DEFAULT NULL,
  `inmail_message_id` varchar(255) DEFAULT NULL,
  `email_account_id` varchar(255) DEFAULT NULL,
  `email_thread_id` varchar(255) DEFAULT NULL,
  `last_email_at` datetime(3) DEFAULT NULL,
  `email_reply_count` bigint(20) DEFAULT 0,
  `priority_tier` varchar(50) DEFAULT 'normal',
  `last_engagement_at` datetime(3) DEFAULT NULL,
  `engagement_count` bigint(20) DEFAULT 0,
  `open_count` bigint(20) DEFAULT 0,
  `reply_count` bigint(20) DEFAULT 0,
  `needs_ml_analysis` tinyint(1) DEFAULT 0,
  `ml_analysis_queued_at` datetime(3) DEFAULT NULL,
  `last_analysis_at` datetime(3) DEFAULT NULL,
  `analysis_status` varchar(50) DEFAULT 'pending',
  `analysis_error` varchar(2000) DEFAULT NULL,
  `win_probability` double DEFAULT 0.1,
  `ml_analysis_version` varchar(50) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `contact_emails` text DEFAULT NULL,
  `email_source` varchar(30) DEFAULT NULL,
  `company_id` varchar(64) DEFAULT NULL,
  `company_website` varchar(500) DEFAULT NULL,
  `primary_domain` varchar(255) DEFAULT NULL,
  `primary_domain_source` varchar(20) DEFAULT NULL,
  `active_roles` text DEFAULT NULL,
  `secondary_websites` text DEFAULT NULL,
  `company_headcount` int(11) DEFAULT NULL,
  `company_industry` text DEFAULT NULL,
  `company_revenue_label` varchar(40) DEFAULT NULL,
  `company_revenue_source` varchar(12) DEFAULT NULL,
  `signal_summary` text DEFAULT NULL,
  `signal_job_title` text DEFAULT NULL,
  `signal_job_url` text DEFAULT NULL,
  `daily_batch_date` date DEFAULT NULL,
  `company_technologies` text DEFAULT NULL,
  `intent_signals` text DEFAULT NULL,
  `intent_level` varchar(8) DEFAULT NULL,
  `company_evidence` text DEFAULT NULL,
  `person_id` char(36) DEFAULT NULL,
  `first_response_date` datetime(3) DEFAULT NULL,
  `first_message_date` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `leads_leadsheet_step_scheduled_idx` (`lead_sheet_id`,`process_step`,`scheduled_for`),
  KEY `leads_campaign_step_scheduled_idx` (`campaign_id`,`process_step`,`scheduled_for`),
  KEY `leads_leadsheet_status_scheduled_idx` (`lead_sheet_id`,`status`,`scheduled_for`),
  KEY `leads_status_step_scheduled_idx` (`status`,`process_step`,`scheduled_for`),
  KEY `leads_status_sentdate_idx` (`status`,`sent_date`),
  KEY `leads_workspace_status_idx` (`workspace_id`,`status`),
  KEY `leads_campaign_status_idx` (`campaign_id`,`status`),
  KEY `leads_leadsheet_status_idx` (`lead_sheet_id`,`status`),
  KEY `leads_workspace_scheduled_idx` (`workspace_id`,`scheduled_for`),
  KEY `leads_workspace_id_idx` (`workspace_id`),
  KEY `leads_campaign_id_idx` (`campaign_id`),
  KEY `leads_lead_sheet_id_idx` (`lead_sheet_id`),
  KEY `leads_scheduled_for_idx` (`scheduled_for`),
  KEY `leads_process_step_idx` (`process_step`),
  KEY `leads_status_idx` (`status`),
  KEY `leads_chat_id_idx` (`chat_id`),
  KEY `leads_profile_id_idx` (`profile_id`),
  KEY `leads_name_idx` (`name`),
  KEY `leads_location_idx` (`location`),
  KEY `leads_updated_at_idx` (`updated_at`),
  KEY `leads_assigned_account_step_scheduled_idx` (`assigned_account_id`,`process_step`,`scheduled_for`),
  KEY `leads_assigned_account_status_idx` (`assigned_account_id`,`status`),
  KEY `leads_assigned_account_id_idx` (`assigned_account_id`),
  KEY `leads_asg_acct_conn_status_idx` (`assigned_account_id`,`connection_status`),
  KEY `leads_email_account_id_idx` (`email_account_id`),
  KEY `leads_email_thread_id_idx` (`email_thread_id`),
  KEY `leads_workspace_chat_updated_idx` (`workspace_id`,`chat_id`,`updated_at`),
  KEY `leads_workspace_emailthread_updated_idx` (`workspace_id`,`email_thread_id`,`updated_at`),
  KEY `leads_workspace_priority_tier_idx` (`workspace_id`,`priority_tier`),
  KEY `leads_workspace_last_engagement_idx` (`workspace_id`,`last_engagement_at`),
  KEY `leads_workspace_engagement_count_idx` (`workspace_id`,`engagement_count`),
  KEY `leads_workspace_person_idx` (`workspace_id`,`person_id`),
  KEY `leads_workspace_person_outreach_idx` (`workspace_id`,`person_id`,`status`,`updated_at`,`created_at`),
  KEY `leads_workspace_email_idx` (`workspace_id`,`email`),
  KEY `leads_workspace_response_idx` (`workspace_id`,`response_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `learning_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `weekly_enabled` tinyint(1) NOT NULL DEFAULT 1,
  `min_occurrences` smallint(5) unsigned NOT NULL DEFAULT 3,
  `experiment_min_sample` int(10) unsigned NOT NULL DEFAULT 100,
  `last_scan_at` datetime(3) DEFAULT NULL,
  `last_weekly_at` datetime(3) DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `learning_signals` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `kind` varchar(24) NOT NULL,
  `fingerprint` char(40) NOT NULL,
  `count` int(10) unsigned NOT NULL DEFAULT 1,
  `first_seen_at` datetime(3) NOT NULL,
  `last_seen_at` datetime(3) NOT NULL,
  `redacted_summary` varchar(400) NOT NULL,
  `evidence_json` text DEFAULT NULL,
  `meta_json` text DEFAULT NULL,
  `status` enum('new','used','dismissed') NOT NULL DEFAULT 'new',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `learning_signals_fp_uq` (`workspace_id`,`fingerprint`),
  KEY `learning_signals_list_idx` (`workspace_id`,`status`,`kind`,`last_seen_at`),
  KEY `learning_signals_count_idx` (`workspace_id`,`count`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_account_aliases` (
  `unipile_account_id` varchar(255) NOT NULL,
  `account_row_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `replaced_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`unipile_account_id`),
  KEY `linkedin_account_aliases_row_idx` (`account_row_id`),
  KEY `linkedin_account_aliases_ws_idx` (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_accounts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `account_id` varchar(255) NOT NULL,
  `provider_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `account_name` varchar(255) NOT NULL,
  `first_name` varchar(255) DEFAULT NULL,
  `last_name` varchar(255) DEFAULT NULL,
  `occupation` varchar(500) DEFAULT NULL,
  `current_company` varchar(500) DEFAULT NULL,
  `time_at_current_company` varchar(100) DEFAULT NULL,
  `email` varchar(255) DEFAULT NULL,
  `profile_url` varchar(1000) DEFAULT NULL,
  `profile_picture_url` varchar(1000) DEFAULT NULL,
  `connections_count` bigint(20) DEFAULT 0,
  `location` varchar(255) DEFAULT NULL,
  `headline` varchar(500) DEFAULT NULL,
  `is_premium` tinyint(1) DEFAULT 0,
  `linkedin_account_type` varchar(50) DEFAULT 'classic',
  `status` varchar(50) DEFAULT 'active',
  `daily_import_limit` bigint(20) DEFAULT 5000,
  `leads_imported_today` bigint(20) DEFAULT 0,
  `last_import_date` datetime(3) DEFAULT NULL,
  `weekly_connection_limit` bigint(20) DEFAULT 100,
  `weekly_message_limit` bigint(20) DEFAULT 100,
  `weekly_inmail_limit` bigint(20) DEFAULT 100,
  `connection_min_delay` bigint(20) DEFAULT 10,
  `connection_max_delay` bigint(20) DEFAULT 200,
  `message_min_delay` bigint(20) DEFAULT 10,
  `message_max_delay` bigint(20) DEFAULT 200,
  `inmail_min_delay` bigint(20) DEFAULT 10,
  `inmail_max_delay` bigint(20) DEFAULT 200,
  `last_activity` datetime(3) DEFAULT NULL,
  `daily_metrics` text DEFAULT NULL,
  `metrics_json` text DEFAULT NULL,
  `settings_json` varchar(2000) DEFAULT NULL,
  `limits_json` varchar(1000) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `inmail_balance` int(11) DEFAULT NULL,
  `last_inmail_check` datetime(3) DEFAULT NULL,
  `removed_at` datetime(3) DEFAULT NULL,
  `removed_reason` varchar(32) DEFAULT NULL,
  `identity_key` varchar(520) GENERATED ALWAYS AS (case when `workspace_id` = 'pending-workspace' or `provider_id` in ('','pending-provider') or `removed_reason` = 'merged' then NULL else concat(`workspace_id`,':',`provider_id`) end) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_linkedin_accounts_identity` (`identity_key`),
  KEY `linkedin_accounts_user_idx` (`user_id`),
  KEY `linkedin_accounts_workspace_idx` (`workspace_id`),
  KEY `linkedin_accounts_user_status_idx` (`user_id`,`status`),
  KEY `linkedin_accounts_account_id_idx` (`account_id`),
  KEY `linkedin_accounts_provider_id_idx` (`provider_id`),
  KEY `linkedin_accounts_status_idx` (`status`),
  KEY `linkedin_accounts_ws_removed_idx` (`workspace_id`,`removed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_api_usage` (
  `account_id` varchar(64) NOT NULL,
  `usage_date` date NOT NULL,
  `calls` int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (`account_id`,`usage_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_companies` (
  `company_id` varchar(64) NOT NULL,
  `name` varchar(255) DEFAULT NULL,
  `website` varchar(500) DEFAULT NULL,
  `domain` varchar(255) DEFAULT NULL,
  `fetched_at` datetime(3) NOT NULL,
  `employee_count` int(11) DEFAULT NULL,
  `headcount_growth_12m` int(11) DEFAULT NULL,
  `founded_year` smallint(6) DEFAULT NULL,
  `industry` varchar(160) DEFAULT NULL,
  `profile_fetched_at` datetime(3) DEFAULT NULL,
  `revenue_min_m` decimal(10,2) DEFAULT NULL,
  `revenue_max_m` decimal(10,2) DEFAULT NULL,
  `revenue_checked_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`company_id`),
  KEY `idx_linkedin_companies_domain` (`domain`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_connect_blocks` (
  `id` char(36) NOT NULL,
  `blocked_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `attempting_user_id` varchar(255) NOT NULL,
  `attempting_workspace_id` varchar(255) DEFAULT NULL,
  `provider_id` varchar(255) NOT NULL,
  `claim_id` char(36) DEFAULT NULL,
  `unipile_account_id` varchar(255) DEFAULT NULL,
  `unipile_deleted` tinyint(1) NOT NULL DEFAULT 0,
  `unipile_action` varchar(16) NOT NULL DEFAULT 'none',
  `reason` varchar(64) NOT NULL DEFAULT 'different_user',
  `source` varchar(16) NOT NULL DEFAULT 'hosted',
  `seen_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `linkedin_connect_blocks_user_idx` (`attempting_user_id`,`blocked_at`),
  KEY `linkedin_connect_blocks_claim_idx` (`claim_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_connect_invites` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(191) NOT NULL,
  `created_by` varchar(191) NOT NULL,
  `token_hash` char(64) NOT NULL,
  `label` varchar(80) DEFAULT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `expires_at` datetime(3) NOT NULL,
  `opened_at` datetime(3) DEFAULT NULL,
  `connected_at` datetime(3) DEFAULT NULL,
  `account_id` varchar(191) DEFAULT NULL,
  `refusal_code` varchar(64) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `revoked_by` varchar(191) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `linkedin_connect_invites_token` (`token_hash`),
  KEY `linkedin_connect_invites_workspace` (`workspace_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_identity_claims` (
  `id` char(36) NOT NULL,
  `provider_id` varchar(255) NOT NULL,
  `first_user_id` varchar(255) NOT NULL,
  `first_user_email` varchar(255) DEFAULT NULL,
  `first_workspace_id` varchar(255) DEFAULT NULL,
  `first_org_id` char(36) DEFAULT NULL,
  `first_claimed_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `released_at` datetime(3) DEFAULT NULL,
  `released_by` varchar(255) DEFAULT NULL,
  `release_count` int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_linkedin_identity_claims_provider` (`provider_id`),
  KEY `linkedin_identity_claims_user_idx` (`first_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `linkedin_removal_schedule` (
  `user_id` varchar(255) NOT NULL,
  `failed_at` datetime(3) NOT NULL,
  `last_failure_at` datetime(3) NOT NULL,
  `failure_count` int(10) unsigned NOT NULL DEFAULT 1,
  `failure_source` varchar(16) NOT NULL,
  `remove_at` datetime(3) NOT NULL,
  `warning_due_at` datetime(3) NOT NULL,
  `warning_claimed_at` datetime(3) DEFAULT NULL,
  `warning_attempts` int(10) unsigned NOT NULL DEFAULT 0,
  `warning_error` varchar(255) DEFAULT NULL,
  `warning_sent_at` datetime(3) DEFAULT NULL,
  `removed_at` datetime(3) DEFAULT NULL,
  `cancelled_at` datetime(3) DEFAULT NULL,
  `cancel_reason` varchar(32) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`user_id`),
  KEY `linkedin_removal_pending_idx` (`removed_at`,`cancelled_at`,`remove_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `live_activity_prefs` (
  `user_id` varchar(255) NOT NULL,
  `kinds` longtext NOT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`user_id`),
  CONSTRAINT `live_activity_prefs_kinds_json` CHECK (json_valid(`kinds`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `live_activity_tokens` (
  `id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `platform` enum('ios','android') NOT NULL,
  `type` enum('update','push_to_start','fcm') NOT NULL,
  `token` varchar(512) NOT NULL,
  `kind` varchar(16) DEFAULT NULL,
  `entity_id` varchar(64) DEFAULT NULL,
  `activity_id` varchar(64) DEFAULT NULL,
  `bundle_id` varchar(128) DEFAULT NULL,
  `app_version` varchar(32) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `revoked_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `live_activity_tokens_token_uq` (`token`),
  KEY `live_activity_tokens_user_idx` (`user_id`,`revoked_at`,`type`),
  KEY `live_activity_tokens_entity_idx` (`user_id`,`kind`,`entity_id`),
  KEY `live_activity_tokens_revoked_idx` (`revoked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_note_actions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `note_id` char(36) NOT NULL,
  `kind` enum('task','followup_message','quotation','next_meeting','crm_update','sop_update','knowledge_item','memory') NOT NULL,
  `status` enum('proposed','approved','executed','skipped','failed') NOT NULL DEFAULT 'proposed',
  `title` varchar(255) NOT NULL,
  `payload_json` mediumtext NOT NULL,
  `evidence_json` text DEFAULT NULL,
  `flags_json` text DEFAULT NULL,
  `confidence` decimal(3,2) DEFAULT NULL,
  `dedupe_key` char(40) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `person_id` char(36) DEFAULT NULL,
  `booking_id` char(36) DEFAULT NULL,
  `deal_id` char(36) DEFAULT NULL,
  `edited` tinyint(1) NOT NULL DEFAULT 0,
  `decided_by` varchar(255) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `executed_at` datetime(3) DEFAULT NULL,
  `executed_ref_type` varchar(24) DEFAULT NULL,
  `executed_ref_id` varchar(64) DEFAULT NULL,
  `ledger_action_id` char(36) DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `meeting_note_actions_dedupe_uq` (`workspace_id`,`note_id`,`dedupe_key`),
  KEY `meeting_note_actions_note_idx` (`workspace_id`,`note_id`,`status`),
  KEY `meeting_note_actions_lead_idx` (`workspace_id`,`lead_id`,`status`),
  KEY `meeting_note_actions_person_idx` (`workspace_id`,`person_id`,`status`),
  KEY `meeting_note_actions_deal_idx` (`workspace_id`,`deal_id`,`status`),
  KEY `fk_meeting_note_actions_note` (`note_id`),
  CONSTRAINT `fk_meeting_note_actions_note` FOREIGN KEY (`note_id`) REFERENCES `meeting_recordings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_notes_consents` (
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `version` varchar(16) NOT NULL,
  `device_id` char(36) DEFAULT NULL,
  `accepted_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`user_id`,`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_notes_devices` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `label` varchar(120) NOT NULL,
  `token_hash` char(64) NOT NULL,
  `token_prefix` varchar(12) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `revoked_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `meeting_notes_devices_token_uq` (`token_hash`),
  KEY `meeting_notes_devices_user_idx` (`workspace_id`,`user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_notes_pairings` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `code_hash` char(64) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `used_at` datetime(3) DEFAULT NULL,
  `device_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `meeting_notes_pairings_code_uq` (`code_hash`),
  KEY `meeting_notes_pairings_user_idx` (`workspace_id`,`user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_notes_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `monthly_minutes_cap` int(10) unsigned NOT NULL DEFAULT 600,
  `retention_days` int(10) unsigned DEFAULT 365,
  `allow_other_recordings` tinyint(1) NOT NULL DEFAULT 0,
  `allow_auto_record` tinyint(1) NOT NULL DEFAULT 0,
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `actions_json` text DEFAULT NULL,
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_notes_usage` (
  `workspace_id` varchar(255) NOT NULL,
  `period` char(7) NOT NULL,
  `seconds_used` bigint(20) unsigned NOT NULL DEFAULT 0,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`period`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_recording_chunks` (
  `workspace_id` varchar(255) NOT NULL,
  `recording_id` char(36) NOT NULL,
  `channel` enum('mix','you','them') NOT NULL DEFAULT 'mix',
  `idx` int(10) unsigned NOT NULL,
  `bytes` int(10) unsigned NOT NULL,
  `sha256` char(64) NOT NULL,
  `start_ms` int(10) unsigned NOT NULL DEFAULT 0,
  `duration_ms` int(10) unsigned NOT NULL DEFAULT 0,
  `ext` varchar(8) NOT NULL DEFAULT 'webm',
  `state` enum('stored','transcribed') NOT NULL DEFAULT 'stored',
  `result_json` mediumtext DEFAULT NULL,
  `received_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`recording_id`,`channel`,`idx`),
  KEY `fk_meeting_chunks_recording` (`recording_id`),
  CONSTRAINT `fk_meeting_chunks_recording` FOREIGN KEY (`recording_id`) REFERENCES `meeting_recordings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_recordings` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `created_by` varchar(255) NOT NULL,
  `device_id` char(36) DEFAULT NULL,
  `client_session_id` varchar(64) DEFAULT NULL,
  `source` enum('extension','upload') NOT NULL,
  `platform` varchar(16) DEFAULT NULL,
  `title` varchar(255) DEFAULT NULL,
  `state` enum('recording','processing','ready','failed') NOT NULL DEFAULT 'recording',
  `step` varchar(24) DEFAULT NULL,
  `progress_done` int(10) unsigned NOT NULL DEFAULT 0,
  `progress_total` int(10) unsigned NOT NULL DEFAULT 0,
  `summary_state` enum('none','pending','ready','failed') NOT NULL DEFAULT 'none',
  `booking_id` char(36) DEFAULT NULL,
  `calendar_event_ref` varchar(128) DEFAULT NULL,
  `record_mode` enum('click','auto') NOT NULL DEFAULT 'click',
  `lead_id` char(36) DEFAULT NULL,
  `person_id` char(36) DEFAULT NULL,
  `link_source` enum('none','auto','manual') NOT NULL DEFAULT 'none',
  `meeting_hint` varchar(255) DEFAULT NULL,
  `started_at` datetime(3) NOT NULL,
  `ended_at` datetime(3) DEFAULT NULL,
  `duration_ms` bigint(20) unsigned NOT NULL DEFAULT 0,
  `bytes_total` bigint(20) unsigned NOT NULL DEFAULT 0,
  `expected_chunks` int(10) unsigned DEFAULT NULL,
  `mime` varchar(64) DEFAULT NULL,
  `language` varchar(16) DEFAULT NULL,
  `provider` varchar(16) DEFAULT NULL,
  `model` varchar(64) DEFAULT NULL,
  `has_channels` tinyint(1) NOT NULL DEFAULT 0,
  `error_code` varchar(48) DEFAULT NULL,
  `error_message` varchar(255) DEFAULT NULL,
  `attempts` int(10) unsigned NOT NULL DEFAULT 0,
  `finalized_at` datetime(3) DEFAULT NULL,
  `last_chunk_at` datetime(3) DEFAULT NULL,
  `audio_delete_by` datetime(3) DEFAULT NULL,
  `audio_deleted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `meeting_recordings_client_uq` (`workspace_id`,`device_id`,`client_session_id`),
  KEY `meeting_recordings_list_idx` (`workspace_id`,`started_at`),
  KEY `meeting_recordings_state_idx` (`workspace_id`,`state`,`updated_at`),
  KEY `meeting_recordings_booking_idx` (`workspace_id`,`booking_id`),
  KEY `meeting_recordings_lead_idx` (`workspace_id`,`lead_id`),
  KEY `meeting_recordings_person_idx` (`workspace_id`,`person_id`),
  KEY `meeting_recordings_sweep_idx` (`state`,`updated_at`),
  KEY `meeting_recordings_cal_event_idx` (`workspace_id`,`created_by`,`calendar_event_ref`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_summaries` (
  `workspace_id` varchar(255) NOT NULL,
  `recording_id` char(36) NOT NULL,
  `title` varchar(255) DEFAULT NULL,
  `summary` mediumtext NOT NULL,
  `action_items_json` mediumtext DEFAULT NULL,
  `objections_json` mediumtext DEFAULT NULL,
  `questions_json` mediumtext DEFAULT NULL,
  `next_steps_json` mediumtext DEFAULT NULL,
  `suggested_outcome` enum('held','no_show','unknown') NOT NULL DEFAULT 'unknown',
  `outcome_reason` varchar(500) DEFAULT NULL,
  `model` varchar(64) DEFAULT NULL,
  `regen_count` int(10) unsigned NOT NULL DEFAULT 0,
  `generated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `brief_json` mediumtext DEFAULT NULL,
  `actions_state` enum('none','pending','ready','failed') NOT NULL DEFAULT 'none',
  `actions_generated_at` datetime(3) DEFAULT NULL,
  `actions_gen_count` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`workspace_id`,`recording_id`),
  KEY `fk_meeting_summaries_recording` (`recording_id`),
  CONSTRAINT `fk_meeting_summaries_recording` FOREIGN KEY (`recording_id`) REFERENCES `meeting_recordings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_transcripts` (
  `workspace_id` varchar(255) NOT NULL,
  `recording_id` char(36) NOT NULL,
  `seq` int(10) unsigned NOT NULL,
  `start_ms` int(10) unsigned NOT NULL,
  `end_ms` int(10) unsigned NOT NULL,
  `channel` enum('mix','you','them') NOT NULL DEFAULT 'mix',
  `text` text NOT NULL,
  PRIMARY KEY (`workspace_id`,`recording_id`,`seq`),
  KEY `fk_meeting_transcripts_recording` (`recording_id`),
  CONSTRAINT `fk_meeting_transcripts_recording` FOREIGN KEY (`recording_id`) REFERENCES `meeting_recordings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `meeting_types` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `host_user_id` varchar(255) DEFAULT NULL,
  `team_id` char(36) DEFAULT NULL,
  `schedule_id` char(36) DEFAULT NULL,
  `name` varchar(120) NOT NULL,
  `slug` varchar(80) NOT NULL,
  `description` text DEFAULT NULL,
  `duration_min` smallint(5) unsigned NOT NULL,
  `slot_step_min` smallint(5) unsigned NOT NULL DEFAULT 30,
  `buffer_before_min` smallint(5) unsigned DEFAULT NULL,
  `buffer_after_min` smallint(5) unsigned DEFAULT NULL,
  `min_notice_min` int(10) unsigned DEFAULT NULL,
  `location_kind` enum('meet','custom_link','phone','in_person','external_link') NOT NULL DEFAULT 'meet',
  `location_value` varchar(500) DEFAULT NULL,
  `link_only_url` varchar(1000) DEFAULT NULL,
  `questions_json` mediumtext DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `is_bot_default` tinyint(1) NOT NULL DEFAULT 0,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_by_user_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `segment_ids` longtext DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `meeting_types_slug_uq` (`workspace_id`,`slug`),
  KEY `meeting_types_host_idx` (`workspace_id`,`host_user_id`,`is_active`),
  CONSTRAINT `chk_meeting_type_duration` CHECK (`duration_min` between 5 and 480),
  CONSTRAINT `chk_meeting_type_step` CHECK (`slot_step_min` between 5 and 240)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `member` (
  `id` char(36) NOT NULL,
  `organizationId` char(36) NOT NULL,
  `userId` varchar(255) NOT NULL,
  `role` varchar(32) NOT NULL DEFAULT 'member',
  `createdAt` datetime(3) NOT NULL,
  `updatedAt` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `invitedBy` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_member_org_user` (`organizationId`,`userId`),
  KEY `idx_member_user` (`userId`),
  KEY `idx_member_org` (`organizationId`),
  KEY `idx_member_invitedBy` (`invitedBy`),
  CONSTRAINT `fk_member_invitedBy` FOREIGN KEY (`invitedBy`) REFERENCES `user` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `member_ibfk_1` FOREIGN KEY (`organizationId`) REFERENCES `organizations` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `merge_log` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `object_type` enum('person') NOT NULL DEFAULT 'person',
  `survivor_id` char(36) NOT NULL,
  `merged_id` char(36) NOT NULL,
  `performed_by` varchar(255) NOT NULL,
  `snapshot_json` longtext NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `expires_at` datetime(3) NOT NULL,
  `undone_at` datetime(3) DEFAULT NULL,
  `undone_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `merge_log_survivor_idx` (`workspace_id`,`survivor_id`,`created_at`),
  KEY `merge_log_merged_idx` (`workspace_id`,`merged_id`),
  CONSTRAINT `chk_merge_log_snapshot` CHECK (json_valid(`snapshot_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `message_attachment_holds` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `channel` varchar(10) NOT NULL,
  `campaign_id` char(36) DEFAULT NULL,
  `lead_id` char(36) NOT NULL,
  `step_index` int(11) NOT NULL,
  `reason` varchar(40) NOT NULL,
  `detail` varchar(300) DEFAULT NULL,
  `attempts` int(10) unsigned NOT NULL DEFAULT 1,
  `held_until` datetime(3) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `mah_step_uq` (`lead_id`,`channel`,`step_index`),
  KEY `mah_campaign_idx` (`workspace_id`,`campaign_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `message_attachment_notices` (
  `workspace_id` varchar(255) NOT NULL,
  `campaign_id` char(36) NOT NULL,
  `channel` varchar(10) NOT NULL,
  `reason` varchar(40) NOT NULL,
  `notified_at` datetime(3) NOT NULL,
  PRIMARY KEY (`campaign_id`,`channel`,`reason`),
  KEY `man_ws_idx` (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `message_templates` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `type` varchar(50) DEFAULT 'connection_request',
  `subject` varchar(500) DEFAULT NULL,
  `message` text NOT NULL,
  `is_default` tinyint(1) DEFAULT 0,
  `usage_count` bigint(20) DEFAULT 0,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `current_version` int(10) unsigned NOT NULL DEFAULT 1,
  `attachments_json` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `message_templates_workspace_id_idx` (`workspace_id`),
  KEY `message_templates_type_idx` (`type`),
  KEY `message_templates_is_default_idx` (`is_default`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `message_variations` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) DEFAULT NULL,
  `message_type` varchar(50) NOT NULL,
  `message_content` text NOT NULL,
  `prompt_version` varchar(50) DEFAULT '1.0',
  `llm_used` varchar(100) NOT NULL,
  `tokens_used` bigint(20) DEFAULT 0,
  `selected_for_use` tinyint(1) DEFAULT 0,
  `used_in_sequence` tinyint(1) DEFAULT 0,
  `sent_at` datetime(3) DEFAULT NULL,
  `opened_at` datetime(3) DEFAULT NULL,
  `replied_at` datetime(3) DEFAULT NULL,
  `conversion_event` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `message_variations_workspace_id_idx` (`workspace_id`),
  KEY `message_variations_lead_id_idx` (`lead_id`),
  KEY `message_variations_campaign_id_idx` (`campaign_id`),
  KEY `message_variations_message_type_idx` (`message_type`),
  KEY `message_variations_sent_at_idx` (`sent_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ml_dashboard_cache` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `cache_type` varchar(50) NOT NULL,
  `data` text NOT NULL,
  `generated_at` datetime(3) DEFAULT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `ml_dashboard_cache_workspace_id_idx` (`workspace_id`),
  KEY `ml_dashboard_cache_cache_type_idx` (`cache_type`),
  KEY `ml_dashboard_cache_generated_at_idx` (`generated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `ml_processing_tracker` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `date` datetime(3) NOT NULL,
  `daily_quota` bigint(20) NOT NULL,
  `leads_processed` bigint(20) DEFAULT 0,
  `messages_analyzed` bigint(20) DEFAULT 0,
  `recommendations_generated` bigint(20) DEFAULT 0,
  `campaigns_analyzed_this_week` bigint(20) DEFAULT 0,
  `last_campaign_analyzed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ml_tracker_workspace_date_idx` (`workspace_id`,`date`),
  KEY `ml_processing_tracker_workspace_date_idx` (`workspace_id`,`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `mobile_push_reminders` (
  `booking_id` char(36) NOT NULL,
  `kind` varchar(24) NOT NULL,
  `starts_at` datetime(3) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `sent_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`booking_id`,`kind`,`starts_at`),
  KEY `mobile_push_reminders_sent_idx` (`sent_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `notifications` (
  `id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `type` varchar(50) NOT NULL,
  `title` varchar(255) NOT NULL,
  `body` varchar(2000) NOT NULL,
  `data` text DEFAULT NULL,
  `read` tinyint(1) DEFAULT 0,
  `read_at` datetime(3) DEFAULT NULL,
  `channel` varchar(20) DEFAULT 'in_app',
  `priority` varchar(20) DEFAULT 'normal',
  `image_url` varchar(1000) DEFAULT NULL,
  `action_url` varchar(500) DEFAULT NULL,
  `action_label` varchar(100) DEFAULT NULL,
  `delivered` tinyint(1) DEFAULT 0,
  `delivered_at` datetime(3) DEFAULT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `notifications_user_id_read_idx` (`user_id`,`read`),
  KEY `notifications_user_created_idx` (`user_id`,`created_at`),
  KEY `notifications_user_channel_idx` (`user_id`,`channel`),
  KEY `notifications_user_type_idx` (`user_id`,`type`),
  KEY `notifications_expires_at_idx` (`expires_at`),
  KEY `notifications_workspace_id_idx` (`workspace_id`),
  KEY `notifications_priority_idx` (`priority`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `oauthAccessToken` (
  `id` varchar(128) NOT NULL,
  `accessToken` varchar(255) NOT NULL,
  `refreshToken` varchar(255) NOT NULL,
  `accessTokenExpiresAt` datetime(3) NOT NULL,
  `refreshTokenExpiresAt` datetime(3) NOT NULL,
  `clientId` varchar(255) NOT NULL,
  `userId` varchar(128) DEFAULT NULL,
  `scopes` text NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updatedAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `resource` varchar(512) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `oauthAccessToken_accessToken_uq` (`accessToken`),
  UNIQUE KEY `oauthAccessToken_refreshToken_uq` (`refreshToken`),
  KEY `oauthAccessToken_clientId_idx` (`clientId`),
  KEY `oauthAccessToken_userId_idx` (`userId`),
  KEY `oauthAccessToken_refreshExp_idx` (`refreshTokenExpiresAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `oauthApplication` (
  `id` varchar(128) NOT NULL,
  `name` varchar(255) NOT NULL,
  `icon` text DEFAULT NULL,
  `metadata` text DEFAULT NULL,
  `clientId` varchar(255) NOT NULL,
  `clientSecret` text DEFAULT NULL,
  `redirectUrls` text NOT NULL,
  `type` varchar(32) NOT NULL,
  `disabled` tinyint(1) NOT NULL DEFAULT 0,
  `userId` varchar(128) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updatedAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `oauthApplication_clientId_uq` (`clientId`),
  KEY `oauthApplication_userId_idx` (`userId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `oauthConsent` (
  `id` varchar(128) NOT NULL,
  `clientId` varchar(255) NOT NULL,
  `userId` varchar(128) NOT NULL,
  `scopes` text NOT NULL,
  `consentGiven` tinyint(1) NOT NULL DEFAULT 0,
  `createdAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updatedAt` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `oauthConsent_clientId_idx` (`clientId`),
  KEY `oauthConsent_userId_idx` (`userId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_seat_assignments` (
  `id` char(36) NOT NULL,
  `organization_id` varchar(64) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `quantity` int(11) NOT NULL DEFAULT 1,
  `assigned_by` varchar(255) NOT NULL,
  `assigned_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_org_seat_org_user` (`organization_id`,`user_id`),
  KEY `idx_org_seat_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `organic_signup_attribution` (
  `auth_user_id` varchar(128) NOT NULL,
  `landing_path` varchar(160) NOT NULL,
  `signed_up_at` timestamp NOT NULL,
  PRIMARY KEY (`auth_user_id`),
  KEY `idx_organic_signup_date` (`signed_up_at`),
  CONSTRAINT `fk_organic_signup_user` FOREIGN KEY (`auth_user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `organizations` (
  `id` char(36) NOT NULL,
  `name` varchar(255) NOT NULL,
  `slug` varchar(64) NOT NULL,
  `logo` text DEFAULT NULL,
  `metadata` text DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL,
  `updatedAt` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `app_name` varchar(255) DEFAULT NULL,
  `logo_id` varchar(255) DEFAULT NULL,
  `favicon_id` varchar(255) DEFAULT NULL,
  `primary_color` varchar(20) DEFAULT '#6366f1',
  `accent_color` varchar(20) DEFAULT '#8b5cf6',
  `auth_logo_id` varchar(255) DEFAULT NULL,
  `auth_abstract_id` varchar(255) DEFAULT NULL,
  `terms_url` varchar(500) DEFAULT NULL,
  `privacy_url` varchar(500) DEFAULT NULL,
  `custom_domain` varchar(255) DEFAULT NULL,
  `custom_domain_verification_token` varchar(255) DEFAULT NULL,
  `domain_verified_at` datetime(3) DEFAULT NULL,
  `domain_ssl_status` varchar(32) DEFAULT 'none',
  `from_email` varchar(255) DEFAULT NULL,
  `from_name` varchar(255) DEFAULT NULL,
  `smtp_host` varchar(255) DEFAULT NULL,
  `smtp_port` int(11) DEFAULT NULL,
  `smtp_secure` tinyint(1) DEFAULT 0,
  `smtp_user` varchar(255) DEFAULT NULL,
  `smtp_pass` varchar(255) DEFAULT NULL,
  `plan` enum('free','whitelabel') NOT NULL DEFAULT 'free',
  `status` varchar(32) DEFAULT 'active',
  `owner_user_id` varchar(255) DEFAULT NULL,
  `whitelabel_verified_at` datetime(3) DEFAULT NULL,
  `billing_owner_user_id` varchar(255) DEFAULT NULL,
  `kind` varchar(16) NOT NULL DEFAULT 'personal',
  PRIMARY KEY (`id`),
  UNIQUE KEY `slug` (`slug`),
  KEY `idx_org_owner` (`owner_user_id`),
  KEY `idx_org_slug` (`slug`),
  KEY `idx_org_domain` (`custom_domain`),
  KEY `idx_org_status` (`status`),
  KEY `idx_org_wl_verified` (`whitelabel_verified_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `outbound_message_log` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `account_ref` varchar(255) DEFAULT NULL,
  `chat_id` varchar(255) DEFAULT NULL,
  `origin` varchar(16) NOT NULL,
  `client_ref` varchar(64) DEFAULT NULL,
  `text_hash` char(64) DEFAULT NULL,
  `provider_message_id` varchar(255) DEFAULT NULL,
  `text_preview` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `outbound_message_log_provider_uq` (`workspace_id`,`provider_message_id`),
  KEY `outbound_message_log_lead_idx` (`workspace_id`,`lead_id`,`text_hash`,`created_at`),
  KEY `outbound_message_log_account_idx` (`account_ref`,`origin`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `payment_webhook_events` (
  `id` char(36) NOT NULL,
  `provider` enum('stripe','razorpay') NOT NULL,
  `event_id` varchar(128) NOT NULL,
  `event_type` varchar(64) NOT NULL,
  `received_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `processed_at` datetime(3) DEFAULT NULL,
  `payload` mediumtext DEFAULT NULL,
  `attempts` smallint(5) unsigned NOT NULL DEFAULT 0,
  `mode` varchar(8) NOT NULL DEFAULT 'live',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_provider_event` (`provider`,`event_id`),
  KEY `idx_pwe_pending` (`provider`,`processed_at`,`received_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `pending_ai_replies` (
  `id` char(36) NOT NULL,
  `lead_id` varchar(255) NOT NULL,
  `campaign_id` varchar(255) NOT NULL,
  `chat_id` varchar(255) NOT NULL,
  `account_id` varchar(255) NOT NULL,
  `message` text NOT NULL,
  `message_id` varchar(255) DEFAULT NULL,
  `sender_name` varchar(255) DEFAULT NULL,
  `sender_first_name` varchar(255) DEFAULT NULL,
  `sender_occupation` varchar(500) DEFAULT NULL,
  `sender_profile_url` varchar(500) DEFAULT NULL,
  `sender_provider_id` varchar(255) DEFAULT NULL,
  `timestamp` varchar(255) DEFAULT NULL,
  `status` varchar(50) DEFAULT 'pending',
  `created_at` varchar(255) NOT NULL,
  `processed_at` varchar(255) DEFAULT NULL,
  `error` varchar(1000) DEFAULT NULL,
  `created_at_datetime` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `run_after` datetime(3) DEFAULT NULL,
  `lease_owner` varchar(64) DEFAULT NULL,
  `lease_until` datetime(3) DEFAULT NULL,
  `attempts` int(10) unsigned NOT NULL DEFAULT 0,
  `kind` varchar(16) NOT NULL DEFAULT 'reply',
  `fixed_text` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `pending_ai_replies_message_uq` (`workspace_id`,`message_id`),
  KEY `pending_ai_replies_status_created_idx` (`status`,`created_at_datetime`),
  KEY `pending_ai_replies_lead_id_idx` (`lead_id`),
  KEY `pending_ai_replies_status_idx` (`status`),
  KEY `pending_ai_replies_campaign_id_idx` (`campaign_id`),
  KEY `pending_ai_replies_due_idx` (`status`,`run_after`),
  KEY `pending_ai_replies_lease_idx` (`status`,`lease_until`),
  KEY `pending_ai_replies_workspace_idx` (`workspace_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `people` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `full_name` varchar(255) NOT NULL DEFAULT '',
  `first_name` varchar(255) DEFAULT NULL,
  `last_name` varchar(255) DEFAULT NULL,
  `headline` varchar(500) DEFAULT NULL,
  `location` varchar(255) DEFAULT NULL,
  `avatar_url` varchar(1000) DEFAULT NULL,
  `profile_url` varchar(1000) DEFAULT NULL,
  `company_id` char(36) DEFAULT NULL,
  `company_name` varchar(500) DEFAULT NULL,
  `primary_email` varchar(255) DEFAULT NULL,
  `owner_user_id` varchar(255) DEFAULT NULL,
  `source` varchar(32) NOT NULL DEFAULT 'backfill',
  `hidden` tinyint(1) NOT NULL DEFAULT 0,
  `first_interaction_at` datetime(3) DEFAULT NULL,
  `last_interaction_at` datetime(3) DEFAULT NULL,
  `merged_into` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `people_workspace_merged_name_idx` (`workspace_id`,`merged_into`,`full_name`),
  KEY `people_workspace_company_idx` (`workspace_id`,`company_id`),
  KEY `people_workspace_owner_idx` (`workspace_id`,`owner_user_id`),
  KEY `people_workspace_interaction_idx` (`workspace_id`,`last_interaction_at`),
  KEY `people_workspace_created_idx` (`workspace_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `person_attribution` (
  `workspace_id` varchar(255) NOT NULL,
  `person_id` char(36) NOT NULL,
  `site_id` char(36) DEFAULT NULL,
  `visitor_id` char(36) DEFAULT NULL,
  `identified_via` enum('identify','form') NOT NULL DEFAULT 'identify',
  `identified_at` datetime(3) NOT NULL,
  `created_person` tinyint(1) NOT NULL DEFAULT 0,
  `spilled` tinyint(1) NOT NULL DEFAULT 0,
  `ip_trunc` varchar(45) DEFAULT NULL,
  `first_source` varchar(255) DEFAULT NULL,
  `first_medium` varchar(255) DEFAULT NULL,
  `first_campaign` varchar(255) DEFAULT NULL,
  `first_touch_json` longtext DEFAULT NULL,
  `last_source` varchar(255) DEFAULT NULL,
  `last_medium` varchar(255) DEFAULT NULL,
  `last_campaign` varchar(255) DEFAULT NULL,
  `last_touch_json` longtext DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`person_id`),
  KEY `person_attribution_identified_idx` (`workspace_id`,`identified_at`),
  CONSTRAINT `chk_person_attribution_first` CHECK (`first_touch_json` is null or json_valid(`first_touch_json`)),
  CONSTRAINT `chk_person_attribution_last` CHECK (`last_touch_json` is null or json_valid(`last_touch_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `person_identifiers` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `person_id` char(36) NOT NULL,
  `kind` enum('linkedin_provider_id','member_urn','linkedin_slug','sales_nav_id','email','phone','facebook_psid','instagram_id','x_user_id','x_handle','reddit_username') NOT NULL,
  `value_norm` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `person_identifiers_uq` (`workspace_id`,`kind`,`value_norm`),
  KEY `person_identifiers_person_idx` (`workspace_id`,`person_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `pipeline_stages` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `pipeline_id` char(36) NOT NULL,
  `name` varchar(100) NOT NULL,
  `sort` int(11) NOT NULL DEFAULT 0,
  `probability` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `kind` enum('open','won','lost') NOT NULL DEFAULT 'open',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `pipeline_stages_pipeline_idx` (`workspace_id`,`pipeline_id`,`sort`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `pipelines` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(100) NOT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT 0,
  `sort` int(11) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `pipelines_workspace_idx` (`workspace_id`,`sort`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `playbook_actions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `run_id` char(36) NOT NULL,
  `playbook_id` char(36) NOT NULL,
  `rule_id` char(36) NOT NULL,
  `position` int(11) NOT NULL DEFAULT 0,
  `kind` enum('create_task','followup_message_draft','crm_update','next_meeting_proposal','create_quote_doc','sop_suggestion','memory_proposal') NOT NULL,
  `status` enum('proposed','approved','executed','skipped','failed','expired') NOT NULL DEFAULT 'proposed',
  `autonomy` enum('suggest','act_with_undo') NOT NULL DEFAULT 'suggest',
  `title` varchar(255) NOT NULL,
  `payload_json` mediumtext NOT NULL,
  `evidence_json` text DEFAULT NULL,
  `flags_json` text DEFAULT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `person_id` char(36) DEFAULT NULL,
  `deal_id` char(36) DEFAULT NULL,
  `booking_id` char(36) DEFAULT NULL,
  `edited` tinyint(1) NOT NULL DEFAULT 0,
  `decided_by` varchar(255) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `executed_at` datetime(3) DEFAULT NULL,
  `executed_ref_type` varchar(24) DEFAULT NULL,
  `executed_ref_id` varchar(64) DEFAULT NULL,
  `ledger_action_id` char(36) DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `playbook_actions_run_pos_uq` (`workspace_id`,`run_id`,`position`),
  KEY `playbook_actions_status_idx` (`workspace_id`,`status`,`created_at`),
  KEY `playbook_actions_lead_idx` (`workspace_id`,`lead_id`,`status`),
  KEY `playbook_actions_person_idx` (`workspace_id`,`person_id`,`status`),
  KEY `playbook_actions_deal_idx` (`workspace_id`,`deal_id`,`status`),
  KEY `playbook_actions_pb_idx` (`workspace_id`,`playbook_id`,`status`),
  KEY `fk_playbook_actions_run` (`run_id`),
  CONSTRAINT `fk_playbook_actions_run` FOREIGN KEY (`run_id`) REFERENCES `playbook_runs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `playbook_cursors` (
  `workspace_id` varchar(255) NOT NULL,
  `source` varchar(32) NOT NULL,
  `cursor_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`source`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `playbook_rules` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `playbook_id` char(36) NOT NULL,
  `position` int(11) NOT NULL DEFAULT 0,
  `title` varchar(120) NOT NULL,
  `trigger_event` varchar(40) NOT NULL,
  `conditions_json` text DEFAULT NULL,
  `actions_json` mediumtext NOT NULL,
  `autonomy` enum('off','suggest','act_with_undo') NOT NULL DEFAULT 'suggest',
  `cooldown_hours` int(10) unsigned NOT NULL DEFAULT 24,
  `max_per_lead_per_week` int(10) unsigned NOT NULL DEFAULT 3,
  `delay_minutes` int(10) unsigned NOT NULL DEFAULT 0,
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `review_state` enum('accepted','needs_review','dismissed') NOT NULL DEFAULT 'accepted',
  `source_json` text DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `playbook_rules_pb_idx` (`workspace_id`,`playbook_id`,`position`),
  KEY `playbook_rules_trigger_idx` (`workspace_id`,`trigger_event`,`enabled`),
  KEY `fk_playbook_rules_pb` (`playbook_id`),
  CONSTRAINT `fk_playbook_rules_pb` FOREIGN KEY (`playbook_id`) REFERENCES `playbooks` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `playbook_runs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `playbook_id` char(36) NOT NULL,
  `rule_id` char(36) NOT NULL,
  `trigger_event` varchar(40) NOT NULL,
  `trigger_ref` varchar(191) NOT NULL,
  `entity_type` varchar(16) NOT NULL,
  `entity_id` varchar(64) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `person_id` char(36) DEFAULT NULL,
  `deal_id` char(36) DEFAULT NULL,
  `booking_id` char(36) DEFAULT NULL,
  `status` enum('pending','scheduled','active','done','skipped','failed') NOT NULL DEFAULT 'pending',
  `reason` varchar(40) DEFAULT NULL,
  `detail_json` text DEFAULT NULL,
  `fingerprint` char(40) NOT NULL,
  `event_at` datetime(3) NOT NULL,
  `due_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `playbook_runs_fp_uq` (`workspace_id`,`fingerprint`),
  KEY `playbook_runs_rule_idx` (`workspace_id`,`rule_id`,`entity_id`,`created_at`),
  KEY `playbook_runs_pb_idx` (`workspace_id`,`playbook_id`,`created_at`),
  KEY `playbook_runs_lead_idx` (`workspace_id`,`lead_id`,`created_at`),
  KEY `playbook_runs_due_idx` (`status`,`due_at`),
  KEY `fk_playbook_runs_pb` (`playbook_id`),
  CONSTRAINT `fk_playbook_runs_pb` FOREIGN KEY (`playbook_id`) REFERENCES `playbooks` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `playbook_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `kill_switch` tinyint(1) NOT NULL DEFAULT 0,
  `daily_cap` int(10) unsigned NOT NULL DEFAULT 50,
  `quiet_start` tinyint(4) DEFAULT NULL,
  `quiet_end` tinyint(4) DEFAULT NULL,
  `timezone` varchar(64) NOT NULL DEFAULT 'UTC',
  `updated_by` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `playbooks` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(120) NOT NULL,
  `description` varchar(600) DEFAULT NULL,
  `scope_type` enum('workspace','segment','campaign') NOT NULL DEFAULT 'workspace',
  `scope_id` varchar(64) DEFAULT NULL,
  `status` enum('draft','on','off') NOT NULL DEFAULT 'draft',
  `source` enum('manual','sop','template') NOT NULL DEFAULT 'manual',
  `template_key` varchar(48) DEFAULT NULL,
  `source_doc_id` char(36) DEFAULT NULL,
  `source_doc_version` int(11) DEFAULT NULL,
  `ai_created` tinyint(1) NOT NULL DEFAULT 0,
  `created_by` varchar(255) NOT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `revision` int(10) unsigned NOT NULL DEFAULT 1,
  `last_triggered_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `playbooks_ws_status_idx` (`workspace_id`,`status`,`updated_at`),
  KEY `playbooks_ws_scope_idx` (`workspace_id`,`scope_type`,`scope_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_content_configs` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL DEFAULT 'default',
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `voice_prompt` text DEFAULT NULL,
  `voice_example_post_ids` longtext DEFAULT NULL,
  `voice_tone` varchar(50) DEFAULT 'professional',
  `voice_audience` varchar(500) DEFAULT NULL,
  `sop_content` text DEFAULT NULL,
  `post_format` varchar(50) DEFAULT 'story',
  `post_style` varchar(50) DEFAULT 'conversational',
  `system_prompt` text DEFAULT NULL,
  `forbidden_words` varchar(1000) DEFAULT NULL,
  `required_elements` varchar(1000) DEFAULT NULL,
  `default_max_length` int(11) NOT NULL DEFAULT 3000,
  `default_include_hashtags` tinyint(1) NOT NULL DEFAULT 1,
  `default_include_emoji` tinyint(1) NOT NULL DEFAULT 0,
  `default_call_to_action` varchar(500) DEFAULT NULL,
  `min_training_post_likes` int(11) NOT NULL DEFAULT 300,
  `max_training_posts_to_read` int(11) NOT NULL DEFAULT 5,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `post_content_configs_workspace_name_idx` (`workspace_id`,`name`),
  KEY `post_content_configs_workspace_active_idx` (`workspace_id`,`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_draft_daily_usage` (
  `workspace_id` varchar(191) NOT NULL,
  `usage_date` date NOT NULL,
  `drafts` int(10) unsigned NOT NULL DEFAULT 0,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`usage_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_generation_history` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `generated_post_id` char(36) DEFAULT NULL,
  `trend_id` char(36) DEFAULT NULL,
  `template_id` char(36) DEFAULT NULL,
  `action` varchar(20) NOT NULL,
  `previous_status` varchar(20) DEFAULT NULL,
  `new_status` varchar(20) DEFAULT NULL,
  `metadata` longtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `pgh_workspace_created_idx` (`workspace_id`,`created_at`),
  KEY `pgh_generated_post_idx` (`generated_post_id`),
  KEY `pgh_action_idx` (`action`),
  CONSTRAINT `chk_pgh_metadata_json` CHECK (`metadata` is null or json_valid(`metadata`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_templates` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `description` text DEFAULT NULL,
  `template_type` varchar(50) DEFAULT 'default',
  `template_text` text NOT NULL,
  `tone` varchar(50) DEFAULT 'professional',
  `max_length` int(11) NOT NULL DEFAULT 3000,
  `include_hashtags` tinyint(1) NOT NULL DEFAULT 1,
  `include_emoji` tinyint(1) NOT NULL DEFAULT 0,
  `default_hashtags` longtext DEFAULT NULL,
  `use_count` bigint(20) NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `post_templates_workspace_idx` (`workspace_id`),
  KEY `post_templates_user_idx` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `processing_locks` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `lock_key` varchar(255) NOT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_lock_key` (`lock_key`),
  KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `profile_proposals` (
  `workspace_id` varchar(255) NOT NULL,
  `id` char(36) NOT NULL,
  `kind` enum('profile_fill','settings_sync') NOT NULL DEFAULT 'profile_fill',
  `status` enum('proposed','applied','dismissed','stale') NOT NULL DEFAULT 'proposed',
  `inputs_hash` char(64) NOT NULL,
  `base_revision` int(10) unsigned NOT NULL DEFAULT 0,
  `source_versions` longtext NOT NULL,
  `diff_json` longtext NOT NULL,
  `model` varchar(64) DEFAULT NULL,
  `calls` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_in` int(10) unsigned NOT NULL DEFAULT 0,
  `tokens_out` int(10) unsigned NOT NULL DEFAULT 0,
  `created_by` varchar(255) DEFAULT NULL,
  `decided_by` varchar(255) DEFAULT NULL,
  `decided_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`id`),
  KEY `profile_proposals_recent_idx` (`workspace_id`,`kind`,`created_at`),
  KEY `profile_proposals_status_idx` (`workspace_id`,`kind`,`status`),
  CONSTRAINT `chk_profile_proposals_sources` CHECK (json_valid(`source_versions`)),
  CONSTRAINT `chk_profile_proposals_diff` CHECK (json_valid(`diff_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `profile_versions` (
  `workspace_id` varchar(255) NOT NULL,
  `version` int(10) unsigned NOT NULL,
  `snapshot` longtext NOT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`version`),
  CONSTRAINT `chk_profile_versions_snapshot` CHECK (json_valid(`snapshot`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `property_definitions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `object_type` enum('person','company','deal') NOT NULL,
  `key` varchar(64) NOT NULL,
  `label` varchar(100) NOT NULL,
  `data_type` enum('text','number','boolean','date','select','multi_select','link','user') NOT NULL,
  `is_multi` tinyint(1) NOT NULL DEFAULT 0,
  `is_system` tinyint(1) NOT NULL DEFAULT 0,
  `agent_writable` tinyint(1) NOT NULL DEFAULT 0,
  `sort` int(11) NOT NULL DEFAULT 0,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `property_definitions_key_uq` (`workspace_id`,`object_type`,`key`),
  KEY `property_definitions_sort_idx` (`workspace_id`,`object_type`,`sort`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `property_options` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `definition_id` char(36) NOT NULL,
  `label` varchar(100) NOT NULL,
  `color` varchar(16) DEFAULT NULL,
  `sort` int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `property_options_definition_idx` (`workspace_id`,`definition_id`,`sort`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `property_values` (
  `workspace_id` varchar(255) NOT NULL,
  `object_type` enum('person','company','deal') NOT NULL,
  `object_id` char(36) NOT NULL,
  `definition_id` char(36) NOT NULL,
  `value_text` varchar(1000) DEFAULT NULL,
  `value_num` double DEFAULT NULL,
  `value_date` date DEFAULT NULL,
  `value_bool` tinyint(1) DEFAULT NULL,
  `value_json` longtext DEFAULT NULL,
  `updated_by_type` enum('user','agent','system') NOT NULL DEFAULT 'user',
  `updated_by_id` varchar(255) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`object_type`,`object_id`,`definition_id`),
  KEY `property_values_num_idx` (`workspace_id`,`definition_id`,`value_num`),
  KEY `property_values_date_idx` (`workspace_id`,`definition_id`,`value_date`),
  KEY `property_values_bool_idx` (`workspace_id`,`definition_id`,`value_bool`),
  KEY `property_values_text_idx` (`workspace_id`,`definition_id`,`value_text`(64)),
  CONSTRAINT `chk_property_values_json` CHECK (`value_json` is null or json_valid(`value_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `push_preferences` (
  `user_id` varchar(255) NOT NULL,
  `categories` longtext NOT NULL,
  `quiet_hours_start` varchar(5) DEFAULT NULL,
  `quiet_hours_end` varchar(5) DEFAULT NULL,
  `timezone` varchar(64) NOT NULL DEFAULT 'UTC',
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`user_id`),
  CONSTRAINT `push_preferences_categories_json` CHECK (json_valid(`categories`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `raise_deck_links` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `token` varchar(64) NOT NULL,
  `label` varchar(120) DEFAULT NULL,
  `target_id` char(36) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `expires_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `view_count` int(10) unsigned NOT NULL DEFAULT 0,
  `last_viewed_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `rdl_token_uq` (`token`),
  KEY `rdl_ws_idx` (`workspace_id`,`created_at`),
  KEY `rdl_target_idx` (`workspace_id`,`target_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `raise_decks` (
  `workspace_id` varchar(255) NOT NULL,
  `file_id` char(36) NOT NULL,
  `uploaded_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `raise_match_scores` (
  `workspace_id` varchar(255) NOT NULL,
  `fund_id` char(36) NOT NULL,
  `score` tinyint(3) unsigned NOT NULL,
  `tier` varchar(8) NOT NULL,
  `known` tinyint(3) unsigned NOT NULL,
  `signals_used` varchar(12) NOT NULL,
  `evidence` smallint(5) unsigned NOT NULL DEFAULT 0,
  `shown` tinyint(1) NOT NULL DEFAULT 1,
  `sort_key` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `reasons_json` text DEFAULT NULL,
  `warnings_json` text DEFAULT NULL,
  `breakdown_json` text DEFAULT NULL,
  `scored_for` varchar(64) NOT NULL,
  PRIMARY KEY (`workspace_id`,`fund_id`),
  KEY `rms_all_idx` (`workspace_id`,`sort_key`),
  KEY `rms_shown_idx` (`workspace_id`,`shown`,`sort_key`),
  KEY `rms_tier_idx` (`workspace_id`,`tier`,`sort_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `raise_match_status` (
  `workspace_id` varchar(255) NOT NULL,
  `state` varchar(10) NOT NULL DEFAULT 'scoring',
  `stage_pass_done` tinyint(1) NOT NULL DEFAULT 0,
  `done` int(10) unsigned NOT NULL DEFAULT 0,
  `total` int(10) unsigned NOT NULL DEFAULT 0,
  `strong` int(10) unsigned NOT NULL DEFAULT 0,
  `good` int(10) unsigned NOT NULL DEFAULT 0,
  `stretch` int(10) unsigned NOT NULL DEFAULT 0,
  `scored_for` varchar(64) NOT NULL DEFAULT '',
  `marker_parts` varchar(255) DEFAULT NULL,
  `run_id` varchar(36) DEFAULT NULL,
  `started_at` datetime(3) DEFAULT NULL,
  `heartbeat_at` datetime(3) DEFAULT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  `error` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `raise_profiles` (
  `workspace_id` varchar(255) NOT NULL,
  `round_name` varchar(80) DEFAULT NULL,
  `target_usd` bigint(20) DEFAULT NULL,
  `min_cheque_usd` bigint(20) DEFAULT NULL,
  `needs_lead` tinyint(1) DEFAULT NULL,
  `sectors` varchar(500) NOT NULL DEFAULT '',
  `business_model` varchar(24) DEFAULT NULL,
  `geography_json` text DEFAULT NULL,
  `traction_json` text DEFAULT NULL,
  `use_of_funds` text DEFAULT NULL,
  `runway_months` smallint(6) DEFAULT NULL,
  `existing_investors` text DEFAULT NULL,
  `deck_url` varchar(500) DEFAULT NULL,
  `dataroom_url` varchar(500) DEFAULT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'planning',
  `revision` int(10) unsigned NOT NULL DEFAULT 1,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_candidates` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `job_id` varchar(36) NOT NULL,
  `lead_id` varchar(36) DEFAULT NULL,
  `profile_key` varchar(128) NOT NULL,
  `profile_id` varchar(128) DEFAULT NULL,
  `public_id` varchar(128) DEFAULT NULL,
  `name` varchar(200) NOT NULL,
  `headline` varchar(500) DEFAULT NULL,
  `location` varchar(200) DEFAULT NULL,
  `current_company` varchar(200) DEFAULT NULL,
  `current_title` varchar(200) DEFAULT NULL,
  `profile_url` varchar(500) DEFAULT NULL,
  `picture_url` varchar(1000) DEFAULT NULL,
  `source` varchar(20) NOT NULL DEFAULT 'search',
  `applicant_id` varchar(64) DEFAULT NULL,
  `open_to_work` tinyint(1) NOT NULL DEFAULT 0,
  `profile_json` mediumtext DEFAULT NULL,
  `stage` varchar(20) NOT NULL DEFAULT 'sourced',
  `rejection_reason` varchar(20) DEFAULT NULL,
  `tags_json` text DEFAULT NULL,
  `fit_score` tinyint(3) unsigned DEFAULT NULL,
  `fit_tier` varchar(8) DEFAULT NULL,
  `fit_json` text DEFAULT NULL,
  `fit_ai_line` varchar(400) DEFAULT NULL,
  `fit_ai_at` datetime(3) DEFAULT NULL,
  `stage_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `rc_job_profile_uq` (`job_id`,`profile_key`),
  KEY `rc_ws_job_stage` (`workspace_id`,`job_id`,`stage`),
  KEY `rc_ws_profile` (`workspace_id`,`profile_key`),
  KEY `rc_lead` (`lead_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_clients` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(200) NOT NULL,
  `name_key` varchar(200) NOT NULL,
  `website` varchar(500) DEFAULT NULL,
  `domain` varchar(255) DEFAULT NULL,
  `linkedin_company_id` varchar(64) DEFAULT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'active',
  `contacts_json` text DEFAULT NULL,
  `fee_type` varchar(8) DEFAULT NULL,
  `fee_percent` decimal(5,2) DEFAULT NULL,
  `fee_fixed` decimal(14,2) DEFAULT NULL,
  `fee_currency` varchar(3) DEFAULT NULL,
  `guarantee_days` smallint(5) unsigned DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `owner_id` varchar(255) DEFAULT NULL,
  `last_touched_at` datetime(3) DEFAULT NULL,
  `last_touched_by` varchar(255) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `rcl_ws_name` (`workspace_id`,`name_key`),
  KEY `rcl_ws_domain` (`workspace_id`,`domain`),
  KEY `rcl_ws_owner` (`workspace_id`,`owner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_contact_log` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `profile_key` varchar(128) NOT NULL,
  `action` varchar(16) NOT NULL,
  `actor_id` varchar(255) DEFAULT NULL,
  `emails` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `phones` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `leads_changed` int(10) unsigned NOT NULL DEFAULT 0,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `rcl_ws_person` (`workspace_id`,`profile_key`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_contacts` (
  `workspace_id` varchar(255) NOT NULL,
  `profile_key` varchar(128) NOT NULL,
  `emails_json` text DEFAULT NULL,
  `phones_json` text DEFAULT NULL,
  `removed_at` datetime(3) DEFAULT NULL,
  `removed_by` varchar(255) DEFAULT NULL,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`profile_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_jobs` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `client_id` varchar(36) DEFAULT NULL,
  `title` varchar(200) NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'draft',
  `location_text` varchar(200) DEFAULT NULL,
  `locations_json` text DEFAULT NULL,
  `workplace` varchar(12) DEFAULT NULL,
  `employment_type` varchar(16) DEFAULT NULL,
  `seniority` varchar(16) DEFAULT NULL,
  `min_years` tinyint(3) unsigned DEFAULT NULL,
  `max_years` tinyint(3) unsigned DEFAULT NULL,
  `description` mediumtext DEFAULT NULL,
  `must_haves_json` text DEFAULT NULL,
  `nice_to_haves_json` text DEFAULT NULL,
  `salary_min` int(10) unsigned DEFAULT NULL,
  `salary_max` int(10) unsigned DEFAULT NULL,
  `salary_currency` varchar(3) DEFAULT NULL,
  `salary_period` varchar(8) DEFAULT NULL,
  `hiring_manager_id` varchar(255) DEFAULT NULL,
  `hiring_manager_name` varchar(120) DEFAULT NULL,
  `linkedin_account_id` varchar(36) DEFAULT NULL,
  `lead_sheet_id` varchar(36) DEFAULT NULL,
  `meeting_type_id` varchar(36) DEFAULT NULL,
  `search_json` text DEFAULT NULL,
  `li_job_id` varchar(64) DEFAULT NULL,
  `li_project_id` varchar(64) DEFAULT NULL,
  `li_status` varchar(12) DEFAULT NULL,
  `li_publish_json` text DEFAULT NULL,
  `li_applicants_synced_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `rj_ws_status` (`workspace_id`,`status`,`updated_at`),
  KEY `rj_sheet` (`lead_sheet_id`),
  KEY `rj_ws_client` (`workspace_id`,`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_notes` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `candidate_id` varchar(36) NOT NULL,
  `author_id` varchar(255) DEFAULT NULL,
  `body` text NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `rn_candidate` (`candidate_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_people` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `profile_key` varchar(128) NOT NULL,
  `profile_id` varchar(128) DEFAULT NULL,
  `public_id` varchar(128) DEFAULT NULL,
  `name` varchar(200) NOT NULL,
  `headline` varchar(500) DEFAULT NULL,
  `location` varchar(200) DEFAULT NULL,
  `current_company` varchar(200) DEFAULT NULL,
  `current_title` varchar(200) DEFAULT NULL,
  `profile_url` varchar(500) DEFAULT NULL,
  `picture_url` varchar(1000) DEFAULT NULL,
  `open_to_work` tinyint(1) NOT NULL DEFAULT 0,
  `profile_json` mediumtext DEFAULT NULL,
  `tags_json` text DEFAULT NULL,
  `owner_id` varchar(255) DEFAULT NULL,
  `last_touched_at` datetime(3) DEFAULT NULL,
  `last_touched_by` varchar(255) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `rp_ws_profile_uq` (`workspace_id`,`profile_key`),
  KEY `rp_ws_owner` (`workspace_id`,`owner_id`),
  KEY `rp_ws_touched` (`workspace_id`,`last_touched_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_placements` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `candidate_id` varchar(36) NOT NULL,
  `job_id` varchar(36) NOT NULL,
  `client_id` varchar(36) DEFAULT NULL,
  `recruiter_id` varchar(255) DEFAULT NULL,
  `candidate_name` varchar(200) DEFAULT NULL,
  `start_date` date NOT NULL,
  `salary` decimal(14,2) DEFAULT NULL,
  `currency` varchar(3) DEFAULT NULL,
  `fee_amount` decimal(14,2) DEFAULT NULL,
  `fee_edited` tinyint(1) NOT NULL DEFAULT 0,
  `guarantee_end` date DEFAULT NULL,
  `invoice_status` varchar(10) NOT NULL DEFAULT 'not_sent',
  `notes` text DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `rpl_candidate_uq` (`candidate_id`),
  KEY `rpl_ws_start` (`workspace_id`,`start_date`),
  KEY `rpl_ws_client` (`workspace_id`,`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_settings` (
  `workspace_id` varchar(255) NOT NULL,
  `agency_mode` tinyint(1) NOT NULL DEFAULT 0,
  `updated_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_share_links` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `shortlist_id` varchar(36) NOT NULL,
  `token_hash` char(64) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `view_count` int(10) unsigned NOT NULL DEFAULT 0,
  `last_viewed_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `rsl_token_uq` (`token_hash`),
  KEY `rsl_ws_list` (`workspace_id`,`shortlist_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_shortlist_items` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `shortlist_id` varchar(36) NOT NULL,
  `candidate_id` varchar(36) NOT NULL,
  `position` smallint(5) unsigned NOT NULL DEFAULT 0,
  `note` text DEFAULT NULL,
  `note_ai_at` datetime(3) DEFAULT NULL,
  `fields_json` text DEFAULT NULL,
  `name_revealed` tinyint(1) NOT NULL DEFAULT 0,
  `name_requested_at` datetime(3) DEFAULT NULL,
  `feedback` varchar(16) DEFAULT NULL,
  `feedback_comment` text DEFAULT NULL,
  `feedback_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `rshi_list_cand_uq` (`shortlist_id`,`candidate_id`),
  KEY `rshi_ws_cand` (`workspace_id`,`candidate_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_shortlists` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `job_id` varchar(36) NOT NULL,
  `client_id` varchar(36) DEFAULT NULL,
  `title` varchar(200) NOT NULL,
  `intro` text DEFAULT NULL,
  `hide_names` tinyint(1) NOT NULL DEFAULT 0,
  `fields_json` text DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `rsh_ws_job` (`workspace_id`,`job_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `recruit_stage_log` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `job_id` varchar(36) NOT NULL,
  `candidate_id` varchar(36) NOT NULL,
  `from_stage` varchar(20) DEFAULT NULL,
  `to_stage` varchar(20) NOT NULL,
  `rejection_reason` varchar(20) DEFAULT NULL,
  `actor_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `rsl_candidate` (`candidate_id`,`created_at`),
  KEY `rsl_ws_job` (`workspace_id`,`job_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_attributions` (
  `referred_user_id` varchar(255) NOT NULL,
  `link_id` char(36) NOT NULL,
  `clicked_at` datetime(3) NOT NULL,
  `attributed_at` datetime(3) NOT NULL,
  `percent_locked` decimal(5,2) DEFAULT NULL,
  `first_paid_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`referred_user_id`),
  KEY `referral_attributions_link` (`link_id`,`attributed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_clicks` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `link_id` char(36) NOT NULL,
  `clicked_at` datetime(3) NOT NULL,
  `ip_hash` char(64) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `referral_clicks_link` (`link_id`,`clicked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_commissions` (
  `id` char(36) NOT NULL,
  `link_id` char(36) NOT NULL,
  `referred_user_id` varchar(255) NOT NULL,
  `provider` varchar(16) NOT NULL,
  `source_key` varchar(255) NOT NULL,
  `kind` enum('payment','refund','dispute','dispute_reversal') NOT NULL,
  `parent_id` char(36) DEFAULT NULL,
  `invoice_id` varchar(255) DEFAULT NULL,
  `payment_intent_id` varchar(255) DEFAULT NULL,
  `charge_id` varchar(255) DEFAULT NULL,
  `month_index` tinyint(4) DEFAULT NULL,
  `base_minor` bigint(20) NOT NULL DEFAULT 0,
  `currency` char(3) NOT NULL,
  `percent` decimal(5,2) NOT NULL,
  `commission_minor` bigint(20) NOT NULL,
  `status` enum('held','approved','paid','void') NOT NULL,
  `available_at` datetime(3) NOT NULL,
  `payout_id` char(36) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `referral_commissions_source` (`source_key`),
  KEY `referral_commissions_link` (`link_id`,`created_at`),
  KEY `referral_commissions_status` (`status`,`available_at`),
  KEY `referral_commissions_invoice` (`invoice_id`),
  KEY `referral_commissions_pi` (`payment_intent_id`),
  KEY `referral_commissions_charge` (`charge_id`),
  KEY `referral_commissions_parent` (`parent_id`),
  KEY `referral_commissions_link_status` (`link_id`,`status`),
  KEY `referral_commissions_payout` (`payout_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_conversions` (
  `id` char(36) NOT NULL,
  `link_id` char(36) NOT NULL,
  `referred_user_id` varchar(255) NOT NULL,
  `provider` varchar(16) NOT NULL,
  `payment_id` varchar(64) NOT NULL,
  `amount_minor` bigint(20) NOT NULL,
  `currency` char(3) NOT NULL,
  `commission_percent` decimal(5,2) NOT NULL,
  `commission_minor` bigint(20) NOT NULL,
  `status` enum('owed','paid','void') NOT NULL DEFAULT 'owed',
  `paid_at` datetime(3) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `referral_conversions_user` (`referred_user_id`),
  UNIQUE KEY `referral_conversions_payment` (`payment_id`),
  KEY `referral_conversions_link` (`link_id`,`created_at`),
  KEY `referral_conversions_status` (`status`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_links` (
  `id` char(36) NOT NULL,
  `code` varchar(32) NOT NULL,
  `kind` enum('partner','customer') NOT NULL,
  `owner_user_id` varchar(255) DEFAULT NULL,
  `partner_name` varchar(200) DEFAULT NULL,
  `partner_email` varchar(255) DEFAULT NULL,
  `dashboard_token_hash` char(64) DEFAULT NULL,
  `commission_percent` decimal(5,2) NOT NULL,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `reward_kind` enum('cash','credit') DEFAULT NULL,
  `commission_months` int(11) NOT NULL DEFAULT 12,
  `referee_coupon_id` varchar(64) DEFAULT NULL,
  `promo_code` varchar(64) DEFAULT NULL,
  `payout_method` varchar(16) DEFAULT NULL,
  `stripe_connect_account_id` varchar(64) DEFAULT NULL,
  `payout_email` varchar(255) DEFAULT NULL,
  `wise_recipient_id` bigint(20) DEFAULT NULL,
  `wise_recipient_label` varchar(255) DEFAULT NULL,
  `wise_recipient_currency` char(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `referral_links_code` (`code`),
  UNIQUE KEY `referral_links_owner` (`owner_user_id`),
  UNIQUE KEY `referral_links_dashboard` (`dashboard_token_hash`),
  UNIQUE KEY `referral_links_promo` (`promo_code`),
  KEY `referral_links_kind` (`kind`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_partner_applications` (
  `id` char(36) NOT NULL,
  `name` varchar(200) NOT NULL,
  `email` varchar(255) NOT NULL,
  `company` varchar(200) DEFAULT NULL,
  `website_url` varchar(500) DEFAULT NULL,
  `channel` varchar(24) NOT NULL,
  `audience_size` varchar(64) DEFAULT NULL,
  `country` varchar(64) DEFAULT NULL,
  `promotion_plan` text NOT NULL,
  `payout_method` varchar(16) NOT NULL,
  `payout_email` varchar(255) DEFAULT NULL,
  `accepted_terms_at` datetime(3) NOT NULL,
  `ip_hash` char(64) DEFAULT NULL,
  `user_agent` varchar(255) DEFAULT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `review_note` varchar(500) DEFAULT NULL,
  `reviewed_by` varchar(255) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `link_id` char(36) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `referral_partner_applications_status` (`status`,`created_at`),
  KEY `referral_partner_applications_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_payouts` (
  `id` char(36) NOT NULL,
  `link_id` char(36) NOT NULL,
  `method` varchar(16) NOT NULL,
  `currency` char(3) NOT NULL,
  `amount_minor` bigint(20) NOT NULL,
  `status` enum('pending','processing','paid','failed','void') NOT NULL DEFAULT 'pending',
  `reference` varchar(255) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `paid_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `commission_count` int(11) NOT NULL DEFAULT 0,
  `gross_minor` bigint(20) NOT NULL DEFAULT 0,
  `clawback_minor` bigint(20) NOT NULL DEFAULT 0,
  `wise_batch_group_id` varchar(64) DEFAULT NULL,
  `wise_transfer_id` bigint(20) DEFAULT NULL,
  `wise_quote_id` varchar(64) DEFAULT NULL,
  `wise_state` varchar(32) DEFAULT NULL,
  `wise_state_at` datetime(3) DEFAULT NULL,
  `source_amount_minor` bigint(20) DEFAULT NULL,
  `fee_minor` bigint(20) DEFAULT NULL,
  `target_currency` char(3) DEFAULT NULL,
  `target_amount_minor` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `referral_payouts_link_ref` (`link_id`,`reference`),
  UNIQUE KEY `referral_payouts_wise_transfer` (`wise_transfer_id`),
  KEY `referral_payouts_link` (`link_id`,`created_at`),
  KEY `referral_payouts_status` (`status`,`created_at`),
  KEY `referral_payouts_status_only` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `referral_rewards` (
  `id` char(36) NOT NULL,
  `link_id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `referred_user_id` varchar(255) DEFAULT NULL,
  `source_key` varchar(255) NOT NULL,
  `kind` enum('free_month','credit','coupon') NOT NULL,
  `amount_minor` bigint(20) DEFAULT NULL,
  `currency` char(3) DEFAULT NULL,
  `months` tinyint(4) DEFAULT NULL,
  `status` enum('pending','granted','void') NOT NULL DEFAULT 'pending',
  `granted_at` datetime(3) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `referral_rewards_source` (`source_key`),
  KEY `referral_rewards_user` (`user_id`,`created_at`),
  KEY `referral_rewards_link` (`link_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `saved_views` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `object_type` enum('person','company','deal') NOT NULL,
  `name` varchar(100) NOT NULL,
  `visibility` enum('workspace','private') NOT NULL DEFAULT 'workspace',
  `owner_user_id` varchar(255) NOT NULL,
  `filters_json` longtext DEFAULT NULL,
  `columns_json` longtext DEFAULT NULL,
  `sort_json` longtext DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `saved_views_type_idx` (`workspace_id`,`object_type`,`name`),
  CONSTRAINT `chk_saved_views_filters` CHECK (`filters_json` is null or json_valid(`filters_json`)),
  CONSTRAINT `chk_saved_views_columns` CHECK (`columns_json` is null or json_valid(`columns_json`)),
  CONSTRAINT `chk_saved_views_sort` CHECK (`sort_json` is null or json_valid(`sort_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `scheduled_posts` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `linkedin_account_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `text` text NOT NULL,
  `external_link` varchar(1000) DEFAULT NULL,
  `scheduled_time` datetime(3) DEFAULT NULL,
  `timezone` varchar(50) DEFAULT 'UTC',
  `status` varchar(50) DEFAULT 'draft',
  `published_at` datetime(3) DEFAULT NULL,
  `unipile_post_id` varchar(255) DEFAULT NULL,
  `error_message` varchar(2000) DEFAULT NULL,
  `attachments` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `scheduled_posts_workspace_idx` (`workspace_id`),
  KEY `scheduled_posts_account_idx` (`linkedin_account_id`),
  KEY `scheduled_posts_status_scheduled_idx` (`status`,`scheduled_time`),
  KEY `scheduled_posts_workspace_status_idx` (`workspace_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `schema_migrations` (
  `version` varchar(190) NOT NULL,
  `number` int(11) NOT NULL,
  `checksum` char(64) NOT NULL,
  `baseline` tinyint(1) NOT NULL DEFAULT 0,
  `execution_ms` int(11) DEFAULT NULL,
  `applied_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`version`),
  KEY `schema_migrations_number_idx` (`number`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `search_index` (
  `workspace_id` varchar(255) NOT NULL,
  `entity_type` varchar(32) NOT NULL,
  `entity_id` varchar(128) NOT NULL,
  `title` varchar(500) NOT NULL,
  `title_norm` varchar(255) NOT NULL,
  `body` mediumtext DEFAULT NULL,
  `tags` varchar(500) DEFAULT NULL,
  `visibility` enum('workspace','private') NOT NULL DEFAULT 'workspace',
  `owner_user_id` varchar(255) DEFAULT NULL,
  `hidden` tinyint(1) NOT NULL DEFAULT 0,
  `href` varchar(512) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`entity_type`,`entity_id`),
  KEY `search_index_title_idx` (`workspace_id`,`entity_type`,`title_norm`(100)),
  FULLTEXT KEY `search_index_ft` (`title`,`body`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `search_watermark` (
  `name` varchar(64) NOT NULL,
  `last_ts` datetime(3) NOT NULL DEFAULT '1970-01-02 00:00:00.000',
  `last_id` varchar(128) NOT NULL DEFAULT '',
  `last_ws` varchar(255) NOT NULL DEFAULT '',
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `sequence_optimization` (
  `id` char(36) NOT NULL,
  `campaign_id` varchar(255) NOT NULL,
  `auto_optimize` tinyint(1) DEFAULT 0,
  `optimization_level` varchar(50) DEFAULT 'conservative',
  `optimize_timing` tinyint(1) DEFAULT 1,
  `optimize_sequence` tinyint(1) DEFAULT 1,
  `optimize_content` tinyint(1) DEFAULT 0,
  `min_confidence_threshold` double DEFAULT 0.7,
  `max_changes_per_day` bigint(20) DEFAULT 10,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `campaign_id` (`campaign_id`),
  KEY `sequence_optimization_campaign_id_idx` (`campaign_id`),
  KEY `sequence_optimization_auto_optimize_idx` (`auto_optimize`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `sequence_patterns` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `pattern_name` varchar(255) NOT NULL,
  `pattern_type` varchar(50) NOT NULL,
  `trigger_conditions` text NOT NULL,
  `actions` text NOT NULL,
  `times_triggered` bigint(20) DEFAULT 0,
  `success_rate` double DEFAULT 0,
  `avg_conversion_time` bigint(20) DEFAULT NULL,
  `confidence_score` double DEFAULT 0,
  `sample_size` bigint(20) DEFAULT 0,
  `last_analyzed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `sequence_patterns_workspace_id_idx` (`workspace_id`),
  KEY `sequence_patterns_pattern_type_idx` (`pattern_type`),
  KEY `sequence_patterns_confidence_idx` (`confidence_score`),
  KEY `sequence_patterns_last_analyzed_idx` (`last_analyzed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `session` (
  `id` varchar(128) NOT NULL,
  `expiresAt` timestamp NOT NULL,
  `token` varchar(255) NOT NULL,
  `createdAt` timestamp NOT NULL DEFAULT current_timestamp(),
  `updatedAt` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `userId` varchar(128) NOT NULL,
  `ipAddress` varchar(45) DEFAULT NULL,
  `userAgent` text DEFAULT NULL,
  `activeOrganizationId` char(36) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `token` (`token`),
  KEY `idx_session_userId` (`userId`),
  KEY `idx_session_token` (`token`),
  CONSTRAINT `session_ibfk_1` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `shared_keyword_merge` (
  `workspace_id` varchar(255) NOT NULL,
  `before_count` int(11) NOT NULL DEFAULT 0,
  `added_count` int(11) NOT NULL DEFAULT 0,
  `overflow_count` int(11) NOT NULL DEFAULT 0,
  `added` longtext DEFAULT NULL,
  `overflow` longtext DEFAULT NULL,
  `merged_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `slot_holds` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `host_user_id` varchar(255) NOT NULL,
  `meeting_type_id` char(36) NOT NULL,
  `lead_id` char(36) DEFAULT NULL,
  `starts_at` datetime(3) NOT NULL,
  `ends_at` datetime(3) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `booking_id` char(36) DEFAULT NULL,
  `token_hash` char(64) NOT NULL,
  `released_at` datetime(3) DEFAULT NULL,
  `release_reason` varchar(32) DEFAULT NULL,
  `created_by_type` enum('user','agent','system','contact') NOT NULL DEFAULT 'user',
  `created_by_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `slot_holds_token_uq` (`token_hash`),
  KEY `slot_holds_host_idx` (`workspace_id`,`host_user_id`,`released_at`,`starts_at`),
  KEY `slot_holds_lead_idx` (`workspace_id`,`lead_id`,`released_at`),
  KEY `slot_holds_expiry_idx` (`released_at`,`expires_at`),
  CONSTRAINT `chk_slot_holds_range` CHECK (`starts_at` < `ends_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `sop_chunks` (
  `id` char(36) NOT NULL,
  `document_id` varchar(255) NOT NULL,
  `document_name` varchar(500) NOT NULL,
  `chunk_index` bigint(20) NOT NULL,
  `text` text NOT NULL,
  `embedding` text NOT NULL,
  `metadata` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `sop_chunks_document_id_idx` (`document_id`),
  KEY `sop_chunks_ws_doc_idx` (`workspace_id`,`document_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `storage_objects` (
  `bucket_id` varchar(64) NOT NULL,
  `file_id` varchar(255) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `uploaded_by` varchar(255) DEFAULT NULL,
  `size_bytes` bigint(20) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`bucket_id`,`file_id`),
  KEY `storage_objects_ws_idx` (`workspace_id`,`bucket_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `suite_access_grants` (
  `id` varchar(36) NOT NULL,
  `workspace_id` varchar(36) NOT NULL,
  `suite` varchar(16) NOT NULL,
  `granted_by_user_id` varchar(128) NOT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `revoked_at` datetime(3) DEFAULT NULL,
  `revoked_by_user_id` varchar(128) DEFAULT NULL,
  `active_key` tinyint(1) GENERATED ALWAYS AS (if(`revoked_at` is null,1,NULL)) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_suite_access_active` (`workspace_id`,`suite`,`active_key`),
  KEY `idx_suite_access_suite` (`suite`,`revoked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `suite_plans` (
  `plan_key` varchar(32) NOT NULL,
  `suite` varchar(16) NOT NULL,
  `kind` varchar(10) NOT NULL DEFAULT 'standalone',
  `label` varchar(80) NOT NULL,
  `tagline` varchar(160) DEFAULT NULL,
  `seat_model` varchar(8) NOT NULL DEFAULT 'per_seat',
  `max_seats` int(11) NOT NULL DEFAULT 1000,
  `price_inr_paise` int(11) DEFAULT NULL,
  `price_usd_cents` int(11) DEFAULT NULL,
  `razorpay_plan_id_inr` varchar(64) DEFAULT NULL,
  `razorpay_plan_id_usd` varchar(64) DEFAULT NULL,
  `stripe_price_id_usd` varchar(64) DEFAULT NULL,
  `trial_days` int(11) NOT NULL DEFAULT 0,
  `credits_per_seat` int(11) NOT NULL DEFAULT 0,
  `trial_credits` int(11) NOT NULL DEFAULT 0,
  `features` text DEFAULT NULL,
  `sort_order` int(11) NOT NULL DEFAULT 0,
  `active` tinyint(1) NOT NULL DEFAULT 0,
  `updated_by` varchar(64) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `razorpay_test_plan_id_inr` varchar(64) DEFAULT NULL,
  `razorpay_test_plan_id_usd` varchar(64) DEFAULT NULL,
  `stripe_test_price_id_usd` varchar(64) DEFAULT NULL,
  PRIMARY KEY (`plan_key`),
  KEY `idx_suite_plans_suite` (`suite`,`active`,`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `suite_subscriptions` (
  `id` char(36) NOT NULL,
  `scope_type` varchar(8) NOT NULL,
  `scope_id` varchar(64) NOT NULL,
  `suite` varchar(16) NOT NULL,
  `kind` varchar(10) NOT NULL DEFAULT 'standalone',
  `plan_key` varchar(32) DEFAULT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'incomplete',
  `provider` varchar(10) NOT NULL DEFAULT 'trial',
  `provider_subscription_id` varchar(64) DEFAULT NULL,
  `pending_subscription_id` varchar(64) DEFAULT NULL,
  `currency` char(3) DEFAULT NULL,
  `seats` int(11) NOT NULL DEFAULT 1,
  `billing_user_id` varchar(64) DEFAULT NULL,
  `trial_started_at` datetime(3) DEFAULT NULL,
  `trial_ends_at` datetime(3) DEFAULT NULL,
  `current_period_end` datetime(3) DEFAULT NULL,
  `cancel_at` datetime(3) DEFAULT NULL,
  `ended_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  `billing_mode` varchar(8) NOT NULL DEFAULT 'live',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_suite_sub_scope` (`scope_type`,`scope_id`,`suite`),
  KEY `idx_suite_sub_provider` (`provider`,`provider_subscription_id`),
  KEY `idx_suite_sub_pending` (`pending_subscription_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `system_articles` (
  `source_feed` varchar(64) NOT NULL,
  `external_id` varchar(128) NOT NULL,
  `title` varchar(1000) NOT NULL,
  `description` text DEFAULT NULL,
  `url` text NOT NULL,
  `content` longtext DEFAULT NULL,
  `author` varchar(255) DEFAULT NULL,
  `published_at` datetime(3) DEFAULT NULL,
  `raw_score` int(11) DEFAULT 50,
  `content_score` int(11) DEFAULT NULL,
  `feed_label` varchar(255) DEFAULT NULL,
  `content_extracted_at` datetime(3) DEFAULT NULL,
  `ai_analyzed_at` datetime(3) DEFAULT NULL,
  `ai_trend_name` varchar(500) DEFAULT NULL,
  `ai_summary` text DEFAULT NULL,
  `ai_why_trending` text DEFAULT NULL,
  `ai_sentiment` varchar(20) DEFAULT NULL,
  `ai_sentiment_score` decimal(4,3) DEFAULT NULL,
  `ai_signal_score` int(11) DEFAULT NULL,
  `ai_entities` longtext DEFAULT NULL,
  `is_trending` tinyint(1) DEFAULT 0,
  `first_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`source_feed`,`external_id`),
  KEY `system_articles_url_idx` (`url`(255)),
  KEY `system_articles_published_idx` (`published_at`),
  KEY `system_articles_signal_idx` (`ai_signal_score`),
  KEY `system_articles_trending_idx` (`is_trending`),
  KEY `system_articles_ai_analyzed` (`ai_analyzed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `system_feed_sources` (
  `id` char(36) NOT NULL,
  `feed_key` varchar(100) NOT NULL,
  `feed_url` varchar(1000) NOT NULL,
  `feed_type` varchar(50) DEFAULT 'rss',
  `is_enabled` tinyint(1) DEFAULT 1,
  `last_fetched_at` datetime(3) DEFAULT NULL,
  `last_item_count` int(11) DEFAULT 0,
  `last_error` text DEFAULT NULL,
  `error_count` int(11) DEFAULT 0,
  `created_at` datetime(3) DEFAULT current_timestamp(3),
  `updated_at` datetime(3) DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `feed_key` (`feed_key`),
  KEY `system_feed_sources_enabled_idx` (`is_enabled`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `tags` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(64) NOT NULL,
  `color` varchar(16) DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `tags_name_uq` (`workspace_id`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `task_comments` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `task_id` char(36) NOT NULL,
  `author_user_id` varchar(255) NOT NULL,
  `body_md` mediumtext NOT NULL,
  `edited_at` datetime(3) DEFAULT NULL,
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `task_comments_task_idx` (`workspace_id`,`task_id`,`deleted_at`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `task_counters` (
  `workspace_id` varchar(255) NOT NULL,
  `last_number` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `task_projects` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(80) NOT NULL,
  `key` varchar(6) NOT NULL,
  `color` varchar(32) DEFAULT NULL,
  `archived_at` datetime(3) DEFAULT NULL,
  `created_by_user_id` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `task_projects_key_uq` (`workspace_id`,`key`),
  KEY `task_projects_workspace_idx` (`workspace_id`,`archived_at`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `tasks` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `number` int(10) unsigned NOT NULL,
  `project_id` char(36) DEFAULT NULL,
  `title` varchar(300) NOT NULL,
  `description_md` mediumtext NOT NULL,
  `status` enum('backlog','todo','in_progress','in_review','done','canceled') NOT NULL DEFAULT 'todo',
  `priority` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `assignee_user_id` varchar(255) DEFAULT NULL,
  `due_at` datetime(3) DEFAULT NULL,
  `created_by_type` enum('user','agent','system') NOT NULL DEFAULT 'user',
  `created_by_id` varchar(255) DEFAULT NULL,
  `sort_order` double NOT NULL DEFAULT 0,
  `version` int(10) unsigned NOT NULL DEFAULT 1,
  `reminded_at` datetime(3) DEFAULT NULL,
  `completed_at` datetime(3) DEFAULT NULL,
  `deleted_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `tasks_number_uq` (`workspace_id`,`number`),
  KEY `tasks_list_idx` (`workspace_id`,`deleted_at`,`status`,`sort_order`,`number`),
  KEY `tasks_assignee_idx` (`workspace_id`,`assignee_user_id`,`status`),
  KEY `tasks_project_idx` (`workspace_id`,`project_id`,`status`),
  KEY `tasks_due_idx` (`workspace_id`,`due_at`),
  CONSTRAINT `chk_tasks_priority` CHECK (`priority` <= 4)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `template_usage` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `template_id` char(36) NOT NULL,
  `template_version` int(10) unsigned DEFAULT NULL,
  `campaign_id` char(36) NOT NULL,
  `step_key` varchar(60) NOT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `template_usage_step_uq` (`workspace_id`,`campaign_id`,`step_key`),
  KEY `template_usage_ws_tpl_idx` (`workspace_id`,`template_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `template_versions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `template_id` char(36) NOT NULL,
  `version` int(10) unsigned NOT NULL,
  `name` varchar(255) DEFAULT NULL,
  `type` varchar(50) DEFAULT NULL,
  `subject` varchar(500) DEFAULT NULL,
  `message` text NOT NULL,
  `restored_from` int(10) unsigned DEFAULT NULL,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `template_versions_tpl_ver_uq` (`template_id`,`version`),
  KEY `template_versions_ws_tpl_idx` (`workspace_id`,`template_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `tracking_hits` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `workspace_id` varchar(255) NOT NULL,
  `site_id` char(36) NOT NULL,
  `visitor_id` char(36) NOT NULL,
  `session_id` char(36) NOT NULL,
  `occurred_at` datetime(3) NOT NULL,
  `url` varchar(1000) NOT NULL,
  `referrer` varchar(1000) DEFAULT NULL,
  `title` varchar(300) DEFAULT NULL,
  PRIMARY KEY (`id`,`occurred_at`),
  KEY `tracking_hits_visitor_idx` (`workspace_id`,`visitor_id`,`occurred_at`),
  KEY `tracking_hits_session_idx` (`workspace_id`,`session_id`,`occurred_at`),
  KEY `tracking_hits_time_idx` (`workspace_id`,`occurred_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `tracking_sessions` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `site_id` char(36) NOT NULL,
  `visitor_id` char(36) NOT NULL,
  `client_sid` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `started_at` datetime(3) NOT NULL,
  `last_activity_at` datetime(3) NOT NULL,
  `page_count` int(10) unsigned NOT NULL DEFAULT 0,
  `landing_url` varchar(1000) DEFAULT NULL,
  `referrer` varchar(1000) DEFAULT NULL,
  `utm_source` varchar(255) DEFAULT NULL,
  `utm_medium` varchar(255) DEFAULT NULL,
  `utm_campaign` varchar(255) DEFAULT NULL,
  `utm_term` varchar(255) DEFAULT NULL,
  `utm_content` varchar(255) DEFAULT NULL,
  `click_ids_json` longtext DEFAULT NULL,
  `ip_trunc` varchar(45) DEFAULT NULL,
  `device` varchar(16) DEFAULT NULL,
  `browser` varchar(24) DEFAULT NULL,
  `activity_emitted` tinyint(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `tracking_sessions_client_uq` (`workspace_id`,`visitor_id`,`client_sid`),
  KEY `tracking_sessions_visitor_idx` (`workspace_id`,`visitor_id`,`started_at`),
  KEY `tracking_sessions_time_idx` (`workspace_id`,`started_at`),
  CONSTRAINT `chk_tracking_sessions_clicks` CHECK (`click_ids_json` is null or json_valid(`click_ids_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `tracking_sites` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(120) NOT NULL,
  `public_key` varchar(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `allowed_domains_json` longtext NOT NULL,
  `is_enabled` tinyint(1) NOT NULL DEFAULT 1,
  `auto_capture_forms` tinyint(1) NOT NULL DEFAULT 1,
  `respect_dnt` tinyint(1) NOT NULL DEFAULT 1,
  `emit_page_events` tinyint(1) NOT NULL DEFAULT 1,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `tracking_sites_key_uq` (`public_key`),
  KEY `tracking_sites_workspace_idx` (`workspace_id`,`created_at`),
  CONSTRAINT `chk_tracking_sites_domains` CHECK (json_valid(`allowed_domains_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `tracking_visitors` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `site_id` char(36) NOT NULL,
  `anon_id` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `person_id` char(36) DEFAULT NULL,
  `identified_at` datetime(3) DEFAULT NULL,
  `first_seen_at` datetime(3) NOT NULL,
  `last_seen_at` datetime(3) NOT NULL,
  `first_touch_json` longtext DEFAULT NULL,
  `last_touch_json` longtext DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `tracking_visitors_anon_uq` (`workspace_id`,`site_id`,`anon_id`),
  KEY `tracking_visitors_person_idx` (`workspace_id`,`person_id`),
  KEY `tracking_visitors_seen_idx` (`workspace_id`,`last_seen_at`),
  CONSTRAINT `chk_tracking_visitors_first` CHECK (`first_touch_json` is null or json_valid(`first_touch_json`)),
  CONSTRAINT `chk_tracking_visitors_last` CHECK (`last_touch_json` is null or json_valid(`last_touch_json`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `trend_monitors` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `keywords` longtext NOT NULL,
  `sources` longtext NOT NULL,
  `custom_rss_feeds` longtext DEFAULT NULL,
  `fetch_interval_hours` int(11) NOT NULL DEFAULT 12,
  `last_run_at` datetime(3) DEFAULT NULL,
  `last_run_items_analyzed` int(11) DEFAULT NULL,
  `last_run_trends_persisted` int(11) DEFAULT NULL,
  `last_error` text DEFAULT NULL,
  `min_signal_score` int(11) NOT NULL DEFAULT 50,
  `min_item_count` int(11) NOT NULL DEFAULT 3,
  `max_items_per_run` int(11) NOT NULL DEFAULT 50,
  `trend_age_limit_hours` int(11) NOT NULL DEFAULT 72,
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `trend_monitors_workspace_enabled_idx` (`workspace_id`,`enabled`),
  KEY `trend_monitors_next_run_idx` (`enabled`,`last_run_at`),
  CONSTRAINT `chk_trend_monitors_keywords_json` CHECK (json_valid(`keywords`)),
  CONSTRAINT `chk_trend_monitors_sources_json` CHECK (json_valid(`sources`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `trending_topics` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) DEFAULT NULL,
  `topic_key` varchar(255) NOT NULL,
  `status` varchar(50) DEFAULT 'active',
  `expires_at` datetime(3) DEFAULT NULL,
  `payload_json` text DEFAULT NULL,
  `created_at` datetime(3) DEFAULT current_timestamp(3),
  `updated_at` datetime(3) DEFAULT current_timestamp(3),
  `source_id` char(36) NOT NULL DEFAULT '',
  `topic_title` varchar(500) NOT NULL DEFAULT '',
  `topic_summary` text DEFAULT NULL,
  `source_url` varchar(2000) DEFAULT NULL,
  `source_external_id` varchar(500) DEFAULT NULL,
  `category` varchar(100) DEFAULT NULL,
  `keywords` longtext DEFAULT NULL,
  `trending_score` int(11) NOT NULL DEFAULT 0,
  `search_volume` int(11) DEFAULT NULL,
  `velocity` int(11) DEFAULT NULL,
  `first_seen_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `peak_at` datetime(3) DEFAULT NULL,
  `monitor_id` char(36) DEFAULT NULL,
  `matched_keywords` longtext DEFAULT NULL,
  `ai_trend_name` varchar(500) DEFAULT NULL,
  `ai_summary` text DEFAULT NULL,
  `ai_why_trending` text DEFAULT NULL,
  `ai_sentiment` varchar(20) DEFAULT NULL,
  `ai_sentiment_score` decimal(4,3) DEFAULT NULL,
  `ai_signal_score` int(11) DEFAULT NULL,
  `ai_entities` longtext DEFAULT NULL,
  `ai_analyzed_at` datetime(3) DEFAULT NULL,
  `cross_source_count` int(11) NOT NULL DEFAULT 1,
  `cluster_external_ids` longtext DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `trending_topics_status_idx` (`status`),
  KEY `trending_topics_monitor_idx` (`monitor_id`),
  KEY `trending_topics_workspace_ai_idx` (`workspace_id`,`ai_signal_score`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `unipile_events` (
  `day` date NOT NULL,
  `account_id` varchar(80) NOT NULL,
  `status_code` smallint(6) NOT NULL,
  `occurrences` int(11) NOT NULL DEFAULT 1,
  `last_seen` datetime(3) NOT NULL,
  PRIMARY KEY (`day`,`account_id`,`status_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `user` (
  `id` varchar(128) NOT NULL,
  `name` varchar(255) NOT NULL,
  `email` varchar(255) NOT NULL,
  `emailVerified` tinyint(1) NOT NULL DEFAULT 0,
  `image` varchar(1000) DEFAULT NULL,
  `createdAt` timestamp NOT NULL DEFAULT current_timestamp(),
  `updatedAt` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `banned` tinyint(1) NOT NULL DEFAULT 0,
  `bannedAt` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  KEY `idx_user_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `user_notification_prefs` (
  `id` char(36) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `email_enabled` tinyint(1) DEFAULT 1,
  `push_enabled` tinyint(1) DEFAULT 1,
  `in_app_enabled` tinyint(1) DEFAULT 1,
  `digest_mode` varchar(20) DEFAULT 'immediate',
  `digest_frequency` varchar(20) DEFAULT 'daily',
  `quiet_hours_start` varchar(10) DEFAULT NULL,
  `quiet_hours_end` varchar(10) DEFAULT NULL,
  `timezone` varchar(50) DEFAULT 'UTC',
  `notify_lead_accepted` tinyint(1) DEFAULT 1,
  `notify_lead_replied` tinyint(1) DEFAULT 1,
  `notify_lead_engaged` tinyint(1) DEFAULT 1,
  `notify_campaign_complete` tinyint(1) DEFAULT 1,
  `notify_campaign_daily` tinyint(1) DEFAULT 0,
  `notify_system_alerts` tinyint(1) DEFAULT 1,
  `notify_weekly_report` tinyint(1) DEFAULT 1,
  `fcm_token` varchar(500) DEFAULT NULL,
  `apns_token` varchar(500) DEFAULT NULL,
  `push_token_updated_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `user_id` (`user_id`),
  KEY `user_notification_prefs_user_id_idx` (`user_id`),
  KEY `user_notification_prefs_fcm_token_idx` (`fcm_token`),
  KEY `user_notification_prefs_apns_token_idx` (`apns_token`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `user_profiles` (
  `id` varchar(128) NOT NULL,
  `email` varchar(255) DEFAULT NULL,
  `full_name` varchar(255) DEFAULT NULL,
  `avatar_url` varchar(1000) DEFAULT NULL,
  `active_seats` int(11) DEFAULT 0,
  `price_per_seat` varchar(50) DEFAULT '25.00',
  `subscription_status` varchar(50) DEFAULT 'inactive',
  `subscription_expires` datetime(3) DEFAULT NULL,
  `subscription_cancel_at` datetime(3) DEFAULT NULL,
  `stripe_customer_id` varchar(255) DEFAULT NULL,
  `stripe_subscription_id` varchar(255) DEFAULT NULL,
  `country` varchar(100) DEFAULT NULL,
  `region` varchar(100) DEFAULT NULL,
  `city` varchar(100) DEFAULT NULL,
  `timezone` varchar(100) DEFAULT NULL,
  `language` varchar(50) DEFAULT NULL,
  `ip_address` varchar(100) DEFAULT NULL,
  `signup_location_detected_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `role` varchar(50) DEFAULT 'employee',
  `assigned_workspace_ids` longtext DEFAULT '[]' CHECK (json_valid(`assigned_workspace_ids`)),
  `auth_user_id` varchar(255) DEFAULT NULL,
  `status` varchar(50) DEFAULT 'active',
  `whitelabel_status` enum('inactive','active','trialing','past_due','canceling','canceled') NOT NULL DEFAULT 'inactive',
  `whitelabel_subscription_id` varchar(255) DEFAULT NULL,
  `whitelabel_price_id` varchar(255) DEFAULT NULL,
  `whitelabel_current_period_start` datetime(3) DEFAULT NULL,
  `whitelabel_current_period_end` datetime(3) DEFAULT NULL,
  `whitelabel_cancel_at` datetime(3) DEFAULT NULL,
  `whitelabel_canceled_at` datetime(3) DEFAULT NULL,
  `seats_verified_at` datetime(3) DEFAULT NULL,
  `payment_provider` enum('stripe','razorpay','appsumo') DEFAULT NULL,
  `billing_currency` char(3) NOT NULL DEFAULT 'USD',
  `razorpay_customer_id` varchar(64) DEFAULT NULL,
  `razorpay_subscription_id` varchar(64) DEFAULT NULL,
  `razorpay_payment_method` varchar(20) DEFAULT NULL,
  `razorpay_pending_subscription_id` varchar(64) DEFAULT NULL,
  `razorpay_replaced_subscription_id` varchar(64) DEFAULT NULL,
  `billing_name` varchar(200) DEFAULT NULL,
  `billing_gstin` varchar(15) DEFAULT NULL,
  `billing_state_code` char(2) DEFAULT NULL,
  `billing_address` varchar(500) DEFAULT NULL,
  `platform_admin` tinyint(1) NOT NULL DEFAULT 0,
  `razorpay_seat_plan_id` varchar(40) DEFAULT NULL,
  `billing_move_notified_at` datetime DEFAULT NULL,
  `billing_move_deadline` datetime DEFAULT NULL,
  `complimentary_seats` int(11) NOT NULL DEFAULT 0,
  `billing_starts_at` datetime DEFAULT NULL,
  `razorpay_subscription_plan_id` varchar(64) DEFAULT NULL,
  `razorpay_tester` tinyint(1) NOT NULL DEFAULT 0,
  `razorpay_billing_mode` varchar(8) DEFAULT NULL,
  `lifetime_seats` int(11) NOT NULL DEFAULT 0,
  `lifetime_started_at` datetime(3) DEFAULT NULL,
  `stripe_seat_price_id` varchar(64) DEFAULT NULL,
  `stripe_subscription_price_id` varchar(64) DEFAULT NULL,
  `stripe_billing_mode` varchar(8) DEFAULT NULL,
  `billing_interval` varchar(8) DEFAULT NULL,
  `stripe_pending_seats` int(11) DEFAULT NULL,
  `stripe_pending_seats_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email_idx` (`email`),
  KEY `idx_up_rzp_sub` (`razorpay_subscription_id`),
  KEY `idx_up_rzp_cust` (`razorpay_customer_id`),
  KEY `subscription_status_idx` (`subscription_status`),
  KEY `role_idx` (`role`),
  KEY `auth_user_id_idx` (`auth_user_id`),
  KEY `idx_whitelabel_sub` (`whitelabel_subscription_id`),
  KEY `idx_user_wl_verified` (`seats_verified_at`),
  KEY `user_profiles_razorpay_tester_idx` (`razorpay_tester`),
  KEY `user_profiles_stripe_customer_idx` (`stripe_customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` varchar(255) NOT NULL,
  `email` varchar(255) DEFAULT NULL,
  `first_name` varchar(255) DEFAULT NULL,
  `last_name` varchar(255) DEFAULT NULL,
  `active_workspace_id` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `users_email_idx` (`email`),
  KEY `users_active_workspace_idx` (`active_workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `vc_fund_people` (
  `id` char(36) NOT NULL,
  `fund_id` char(36) NOT NULL,
  `name` varchar(255) NOT NULL,
  `title` varchar(255) DEFAULT NULL,
  `kind` varchar(24) NOT NULL DEFAULT 'partner',
  `decision_maker` tinyint(1) NOT NULL DEFAULT 0,
  `linkedin_url` varchar(500) DEFAULT NULL,
  `email` varchar(255) DEFAULT NULL,
  `twitter_url` varchar(500) DEFAULT NULL,
  `profile_id` varchar(255) DEFAULT NULL,
  `source_url` varchar(500) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `evidence` varchar(12) NOT NULL DEFAULT 'page',
  PRIMARY KEY (`id`),
  UNIQUE KEY `vcp_fund_name_uq` (`fund_id`,`name`),
  KEY `vcp_profile_idx` (`profile_id`),
  KEY `vcp_fund_evidence_idx` (`fund_id`,`evidence`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `vc_funds` (
  `id` char(36) NOT NULL,
  `slug` varchar(120) NOT NULL,
  `name` varchar(255) NOT NULL,
  `website` varchar(500) DEFAULT NULL,
  `linkedin_url` varchar(500) DEFAULT NULL,
  `description` varchar(1000) DEFAULT NULL,
  `hq_city` varchar(120) DEFAULT NULL,
  `fund_type` varchar(24) NOT NULL DEFAULT 'vc',
  `country` varchar(80) NOT NULL DEFAULT 'India',
  `stages` varchar(255) NOT NULL DEFAULT '',
  `sectors` varchar(500) NOT NULL DEFAULT '',
  `cheque_min_usd` bigint(20) DEFAULT NULL,
  `cheque_max_usd` bigint(20) DEFAULT NULL,
  `investing_status` varchar(16) NOT NULL DEFAULT 'unknown',
  `contact_email` varchar(255) DEFAULT NULL,
  `twitter_url` varchar(500) DEFAULT NULL,
  `contact_method` varchar(16) DEFAULT NULL,
  `cold_outreach` varchar(12) DEFAULT NULL,
  `source_url` varchar(500) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `vcf_slug_uq` (`slug`),
  KEY `vcf_country_idx` (`country`,`name`),
  KEY `vcf_name_idx` (`name`),
  KEY `vcf_type_name_idx` (`fund_type`,`name`),
  KEY `vcf_city_idx` (`hq_city`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `vc_portfolio` (
  `id` char(36) NOT NULL,
  `fund_id` char(36) NOT NULL,
  `company` varchar(255) NOT NULL,
  `company_url` varchar(500) DEFAULT NULL,
  `sector` varchar(80) DEFAULT NULL,
  `stage` varchar(24) DEFAULT NULL,
  `year` smallint(6) NOT NULL DEFAULT 0,
  `founders_json` text DEFAULT NULL,
  `source_url` varchar(500) DEFAULT NULL,
  `reviewed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `evidence` varchar(12) NOT NULL DEFAULT 'page',
  PRIMARY KEY (`id`),
  UNIQUE KEY `vcpf_fund_company_year_uq` (`fund_id`,`company`,`year`),
  KEY `vcpf_fund_year_idx` (`fund_id`,`year`),
  KEY `vcpf_fund_evidence_idx` (`fund_id`,`evidence`),
  KEY `vcpf_dirver_idx` (`evidence`,`year`,`sector`,`created_at`),
  KEY `vcpf_fund_stats_idx` (`fund_id`,`evidence`,`sector`,`year`),
  KEY `vcpf_company_idx` (`company`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `verification` (
  `id` varchar(128) NOT NULL,
  `identifier` varchar(255) NOT NULL,
  `value` text NOT NULL,
  `expiresAt` timestamp NOT NULL,
  `createdAt` timestamp NOT NULL DEFAULT current_timestamp(),
  `updatedAt` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_verification_identifier` (`identifier`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `webhook_deliveries` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `endpoint_id` char(36) NOT NULL,
  `event_id` char(36) NOT NULL,
  `event_type` varchar(96) NOT NULL,
  `status` enum('pending','delivered','failed') NOT NULL DEFAULT 'pending',
  `attempt` int(11) NOT NULL DEFAULT 0,
  `last_status_code` smallint(6) DEFAULT NULL,
  `last_error` varchar(500) DEFAULT NULL,
  `next_attempt_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `locked_until` datetime(3) DEFAULT NULL,
  `delivered_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `webhook_deliveries_endpoint_event_uq` (`endpoint_id`,`event_id`),
  KEY `webhook_deliveries_due_idx` (`status`,`next_attempt_at`),
  KEY `webhook_deliveries_endpoint_idx` (`workspace_id`,`endpoint_id`,`created_at`),
  KEY `webhook_deliveries_purge_idx` (`status`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `webhook_dispatch_state` (
  `id` tinyint(4) NOT NULL,
  `cursor_created_at` datetime(3) NOT NULL,
  `cursor_event_id` char(36) NOT NULL DEFAULT '',
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `webhook_endpoints` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `url` varchar(2048) NOT NULL,
  `description` varchar(255) DEFAULT NULL,
  `secret_enc` text NOT NULL,
  `event_types` text NOT NULL,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  `consecutive_failures` int(11) NOT NULL DEFAULT 0,
  `disabled_reason` varchar(255) DEFAULT NULL,
  `disabled_at` datetime(3) DEFAULT NULL,
  `last_success_at` datetime(3) DEFAULT NULL,
  `last_failure_at` datetime(3) DEFAULT NULL,
  `created_by` varchar(255) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  KEY `webhook_endpoints_ws_idx` (`workspace_id`,`active`),
  CONSTRAINT `chk_webhook_endpoints_event_types` CHECK (json_valid(`event_types`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `webhook_intake_endpoints` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `provider` varchar(32) NOT NULL,
  `route_key` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `label` varchar(120) NOT NULL DEFAULT '',
  `secret_enc` text NOT NULL,
  `prev_secret_enc` text DEFAULT NULL,
  `prev_secret_until` datetime(3) DEFAULT NULL,
  `verify_token_enc` text DEFAULT NULL,
  `config_json` text DEFAULT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `created_by` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `webhook_intake_endpoints_route_uq` (`route_key`),
  KEY `webhook_intake_endpoints_ws_idx` (`workspace_id`,`provider`,`enabled`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `webhook_intake_inbox` (
  `id` char(36) NOT NULL,
  `endpoint_id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `provider` varchar(32) NOT NULL,
  `dedupe_key` varchar(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `received_at` datetime(3) NOT NULL,
  `verified` tinyint(1) NOT NULL DEFAULT 0,
  `body` mediumblob DEFAULT NULL,
  `body_bytes` int(11) NOT NULL DEFAULT 0,
  `body_sha256` char(64) NOT NULL,
  `content_type` varchar(120) DEFAULT NULL,
  `headers_json` text DEFAULT NULL,
  `source_ip` varchar(64) DEFAULT NULL,
  `status` enum('pending','processing','done','failed','dead','skipped') NOT NULL DEFAULT 'pending',
  `attempts` int(11) NOT NULL DEFAULT 0,
  `next_attempt_at` datetime(3) NOT NULL,
  `claim_token` char(36) DEFAULT NULL,
  `claimed_at` datetime(3) DEFAULT NULL,
  `processed_at` datetime(3) DEFAULT NULL,
  `error` varchar(1000) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `webhook_intake_inbox_dedupe_uq` (`endpoint_id`,`dedupe_key`),
  KEY `webhook_intake_inbox_drain_idx` (`status`,`next_attempt_at`),
  KEY `webhook_intake_inbox_claim_idx` (`claim_token`),
  KEY `webhook_intake_inbox_retention_idx` (`status`,`processed_at`),
  KEY `webhook_intake_inbox_ws_idx` (`workspace_id`,`received_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `workspace_api_keys` (
  `id` char(36) NOT NULL,
  `workspace_id` varchar(255) NOT NULL,
  `name` varchar(120) NOT NULL,
  `key_prefix` varchar(16) NOT NULL,
  `key_hash` char(64) NOT NULL,
  `scopes` varchar(255) NOT NULL,
  `created_by` varchar(255) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `last_used_at` datetime(3) DEFAULT NULL,
  `last_used_ip` varchar(64) DEFAULT NULL,
  `expires_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  `revoked_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `workspace_api_keys_hash_uq` (`key_hash`),
  KEY `workspace_api_keys_ws_idx` (`workspace_id`,`revoked_at`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `workspace_members` (
  `workspace_id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `role` enum('owner','admin','member','viewer') NOT NULL DEFAULT 'member',
  `invited_by` varchar(255) DEFAULT NULL,
  `source` varchar(24) NOT NULL DEFAULT 'api',
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `updated_at` datetime(3) NOT NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3),
  PRIMARY KEY (`workspace_id`,`user_id`),
  KEY `workspace_members_user_idx` (`user_id`,`workspace_id`),
  KEY `workspace_members_role_idx` (`workspace_id`,`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `workspace_purge_jobs` (
  `id` char(36) NOT NULL,
  `purged_workspace_id` char(36) NOT NULL,
  `requested_by` varchar(255) DEFAULT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `attempts` int(11) NOT NULL DEFAULT 0,
  `stats_json` longtext DEFAULT NULL,
  `error` varchar(1000) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `started_at` datetime(3) DEFAULT NULL,
  `heartbeat_at` datetime(3) DEFAULT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `workspace_purge_jobs_status_idx` (`status`,`heartbeat_at`),
  KEY `workspace_purge_jobs_workspace_idx` (`purged_workspace_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `workspaces` (
  `id` char(36) NOT NULL,
  `name` varchar(255) NOT NULL,
  `description` varchar(2000) DEFAULT NULL,
  `owner_user_id` varchar(255) NOT NULL,
  `organization_id` char(36) DEFAULT NULL,
  `is_default` tinyint(1) DEFAULT 0,
  `member_ids` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT '[]' CHECK (json_valid(`member_ids`)),
  `created_at` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) DEFAULT NULL,
  `bot_paused` tinyint(1) NOT NULL DEFAULT 0,
  `bot_paused_at` datetime(3) DEFAULT NULL,
  `bot_paused_by` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `owner_idx` (`owner_user_id`),
  KEY `idx_workspace_org` (`organization_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

