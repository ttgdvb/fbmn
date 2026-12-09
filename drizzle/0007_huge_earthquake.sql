CREATE TABLE `page_unread_counts` (
	`page_id` text PRIMARY KEY NOT NULL,
	`count` integer,
	`checked` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`error` text,
	`lease` text,
	`lock_until` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE no action
);
