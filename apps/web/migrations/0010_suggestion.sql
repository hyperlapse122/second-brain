ALTER TABLE `notes` ADD `suggestion` text;--> statement-breakpoint
UPDATE `notes` SET `suggestion` = json_object('type', 'existing', 'containerId', `suggested_container_id`) WHERE `suggested_container_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `notes` DROP COLUMN `suggested_container_id`;
