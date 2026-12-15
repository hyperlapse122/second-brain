CREATE TABLE `dream_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`key` text NOT NULL,
	`change` text NOT NULL,
	`reason` text NOT NULL,
	`basis` text DEFAULT '{}' NOT NULL,
	`applied` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dream_proposals_key` ON `dream_proposals` (`workspace_id`,`key`);--> statement-breakpoint
CREATE INDEX `dream_proposals_status` ON `dream_proposals` (`workspace_id`,`status`,`created_at`);