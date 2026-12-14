ALTER TABLE `integrations` ADD `oauth_state` text;--> statement-breakpoint
CREATE UNIQUE INDEX `integrations_oauth_state_unique` ON `integrations` (`oauth_state`);