ALTER TABLE `connections` ADD `last_run_at` integer;--> statement-breakpoint
ALTER TABLE `connections` ADD `cursor` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `last_error` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `failures` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `connections` ADD `retry_after` integer;--> statement-breakpoint
ALTER TABLE `projects` ADD `score_weights` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `last_planned_at` integer;--> statement-breakpoint
ALTER TABLE `signals` ADD `kind` text DEFAULT 'discussion' NOT NULL;--> statement-breakpoint
ALTER TABLE `signals` ADD `detail` text;--> statement-breakpoint
ALTER TABLE `signals` ADD `status` text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE `signals` ADD `banned_topic` text;--> statement-breakpoint
ALTER TABLE `topics` ADD `score_parts` text;--> statement-breakpoint
ALTER TABLE `topics` ADD `mix_category` text;--> statement-breakpoint
ALTER TABLE `topics` ADD `fact_coverage` text;--> statement-breakpoint
ALTER TABLE `topics` ADD `merged_into` text;