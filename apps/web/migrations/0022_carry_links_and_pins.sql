ALTER TABLE `dream_proposals` ADD `revert_requested_at` integer;--> statement-breakpoint
ALTER TABLE `links` ADD `carried_from` text;--> statement-breakpoint
ALTER TABLE `note_versions` ADD `pinned` integer;