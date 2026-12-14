-- contract: the worker deployed with 0010 (#10) reads suggestions from `suggestion` and never names this column.
-- Copy any suggestion an older worker wrote only to the old column during the 0010 deploy before dropping it.
UPDATE `notes` SET `suggestion` = json_object('type', 'existing', 'containerId', `suggested_container_id`) WHERE `suggestion` IS NULL AND `suggested_container_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `notes` DROP COLUMN `suggested_container_id`;
