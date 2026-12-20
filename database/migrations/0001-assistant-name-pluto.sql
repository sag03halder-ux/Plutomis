-- 0001: the assistant is called Pluto (it was called Xupy before).
--   copilot_settings.name  new default 'Pluto'; every workspace that still has an old default name ('Xupy' or 'Copilot', which nobody chose)
--                          becomes 'Pluto'. A name a workspace chose itself is not touched.
-- Safe to run again: MODIFY to the same definition changes nothing and the UPDATE only matches the old default names.

ALTER TABLE `copilot_settings` MODIFY COLUMN `name` VARCHAR(24) NOT NULL DEFAULT 'Pluto';
UPDATE `copilot_settings` SET `name` = 'Pluto' WHERE `name` IN ('Xupy', 'Copilot');
