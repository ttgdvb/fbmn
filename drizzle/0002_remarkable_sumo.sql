CREATE TABLE `page_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`page_id` text NOT NULL,
	`kind` text NOT NULL,
	`request_hash` text NOT NULL,
	`status` text NOT NULL,
	`result` text,
	`created` text NOT NULL,
	`updated` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `page_access` ADD `can_publish` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `page_access` ADD `can_message` integer DEFAULT 0 NOT NULL;