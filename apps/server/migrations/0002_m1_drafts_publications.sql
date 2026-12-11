ALTER TABLE `drafts` ADD `meta` text;--> statement-breakpoint
ALTER TABLE `drafts` ADD `checks` text;--> statement-breakpoint
ALTER TABLE `drafts` ADD `return_reason` text;--> statement-breakpoint
ALTER TABLE `publications` ADD `scheduled_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `publications` ADD `confirmed_by` text;--> statement-breakpoint
ALTER TABLE `publications` ADD `body` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `publications` ADD `title` text;--> statement-breakpoint
ALTER TABLE `publications` ADD `external_id` text;--> statement-breakpoint
ALTER TABLE `publications` ADD `last_error` text;