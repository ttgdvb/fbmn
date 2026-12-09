CREATE TABLE `video_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`page_id` text NOT NULL,
	`payload` text NOT NULL,
	`file_size` integer NOT NULL,
	`session` text,
	`video_id` text,
	`start_offset` integer DEFAULT 0 NOT NULL,
	`end_offset` integer DEFAULT 0 NOT NULL,
	`state` text NOT NULL,
	`expires` integer NOT NULL,
	`updated` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `page_actions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE no action
);
