-- 0002: comments a day per LinkedIn account.
-- The feed automation used to count its comments against the weekly message limit divided by 7, shared with messages, so a busy
-- messaging day (or a low weekly limit) held the comments back. Each account now has its own comment cap:
--   linkedin_accounts.daily_comment_limit  comments a day for the account; NULL means the default of 14 (the API never goes above 25).
-- Additive and safe to run again. No foreign keys.

ALTER TABLE `linkedin_accounts` ADD COLUMN IF NOT EXISTS `daily_comment_limit` INT NULL DEFAULT NULL;
