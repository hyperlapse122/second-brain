ALTER TABLE `integration_items` ADD `locator` text;--> statement-breakpoint
ALTER TABLE `integration_items` ADD `checked_at` integer;--> statement-breakpoint
ALTER TABLE `integration_items` ADD `gone_at` integer;--> statement-breakpoint
ALTER TABLE `integration_items` ADD `source_deprecated` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `integration_items_note` ON `integration_items` (`note_id`);