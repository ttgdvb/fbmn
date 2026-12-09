CREATE TABLE `bulk_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`payload` text NOT NULL,
	`request_hash` text NOT NULL,
	`media` text NOT NULL,
	`status` text NOT NULL,
	`upload_lock` integer DEFAULT 0 NOT NULL,
	`expires` integer NOT NULL,
	`created` text NOT NULL,
	`updated` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `bulk_targets` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`page_id` text NOT NULL,
	`page_name` text NOT NULL,
	`action_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`result` text,
	`error` text,
	`attempts` integer DEFAULT 1 NOT NULL,
	`lease_expires` integer DEFAULT 0 NOT NULL,
	`updated` text NOT NULL,
	FOREIGN KEY (`batch_id`) REFERENCES `bulk_posts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bulk_targets_action_id_unique` ON `bulk_targets` (`action_id`);