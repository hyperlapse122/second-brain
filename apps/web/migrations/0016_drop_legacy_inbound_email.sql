-- contract: since 0014 the deployed Worker reads and writes only `inbound_email:<workspaceId>`, never `inbound_email`.
-- Drop the triggers that mirrored the old Worker's writes into the per-workspace rows, then the old row itself.
DROP TRIGGER IF EXISTS `inbound_email_legacy_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inbound_email_legacy_update`;
--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'inbound_email';
