CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`headers_enc` text,
	`allowed_tools` text DEFAULT '[]' NOT NULL,
	`workspace_ids` text,
	`enabled` integer DEFAULT true NOT NULL,
	`last_error` text,
	`last_checked_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `note_sources` (
	`note_id` text NOT NULL,
	`ref` text NOT NULL,
	`via` text NOT NULL,
	`url` text,
	`title` text DEFAULT '' NOT NULL,
	`content` text NOT NULL,
	`fetched_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`note_id`, `ref`)
);
