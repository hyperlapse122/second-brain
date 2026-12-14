-- contract: the worker deployed with 0010 (#10) reads suggestions from `suggestion` and never names this column.
ALTER TABLE `notes` DROP COLUMN `suggested_container_id`;
