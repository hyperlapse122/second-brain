CREATE TABLE `dream_pairs` (
	`low_id` text NOT NULL,
	`high_id` text NOT NULL,
	`low_version` integer NOT NULL,
	`high_version` integer NOT NULL,
	`checked_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`low_id`, `high_id`)
);
--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'dream_cursor';
