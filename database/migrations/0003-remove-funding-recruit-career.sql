-- 0003: the Funding (Raise), Recruit and Careers suites are not part of Plutomis Community any more.
-- Their tables are dropped. These suites were switched off by default and nothing else reads these tables, so a normal installation
-- loses no data. A fresh installation never creates them (they are no longer in 01-schema.sql); this file is for databases created
-- by version 1.0. Safe to run again.

DROP TABLE IF EXISTS `career_application_events`;
DROP TABLE IF EXISTS `career_applications`;
DROP TABLE IF EXISTS `career_contacts`;
DROP TABLE IF EXISTS `career_documents`;
DROP TABLE IF EXISTS `career_jobs`;
DROP TABLE IF EXISTS `career_profiles`;
DROP TABLE IF EXISTS `career_saved_searches`;
DROP TABLE IF EXISTS `fundraising_stage_log`;
DROP TABLE IF EXISTS `fundraising_targets`;
DROP TABLE IF EXISTS `raise_deck_links`;
DROP TABLE IF EXISTS `raise_decks`;
DROP TABLE IF EXISTS `raise_match_scores`;
DROP TABLE IF EXISTS `raise_match_status`;
DROP TABLE IF EXISTS `raise_profiles`;
DROP TABLE IF EXISTS `recruit_candidates`;
DROP TABLE IF EXISTS `recruit_clients`;
DROP TABLE IF EXISTS `recruit_contact_log`;
DROP TABLE IF EXISTS `recruit_contacts`;
DROP TABLE IF EXISTS `recruit_jobs`;
DROP TABLE IF EXISTS `recruit_notes`;
DROP TABLE IF EXISTS `recruit_people`;
DROP TABLE IF EXISTS `recruit_placements`;
DROP TABLE IF EXISTS `recruit_settings`;
DROP TABLE IF EXISTS `recruit_share_links`;
DROP TABLE IF EXISTS `recruit_shortlist_items`;
DROP TABLE IF EXISTS `recruit_shortlists`;
DROP TABLE IF EXISTS `recruit_stage_log`;
DROP TABLE IF EXISTS `suite_access_grants`;
DROP TABLE IF EXISTS `suite_plans`;
DROP TABLE IF EXISTS `suite_subscriptions`;
DROP TABLE IF EXISTS `vc_fund_people`;
DROP TABLE IF EXISTS `vc_funds`;
DROP TABLE IF EXISTS `vc_portfolio`;
