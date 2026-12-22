CREATE TABLE `account_connections` (
	`provider` text PRIMARY KEY NOT NULL,
	`account` text,
	`secret_enc` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'signin' NOT NULL,
	`last_error` text,
	`oauth_state` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_connections_oauth_state_unique` ON `account_connections` (`oauth_state`);