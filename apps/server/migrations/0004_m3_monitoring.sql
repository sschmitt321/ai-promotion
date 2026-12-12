ALTER TABLE `monitor_results` ADD `status` text;--> statement-breakpoint
ALTER TABLE `monitor_results` ADD `summary` text;--> statement-breakpoint
ALTER TABLE `monitor_results` ADD `publication_id` text REFERENCES publications(id);--> statement-breakpoint
CREATE INDEX `monitor_project_kind` ON `monitor_results` (`project_id`,`kind`,`created_at`);--> statement-breakpoint
ALTER TABLE `projects` ADD `watch_pages` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `last_checked_at` integer;--> statement-breakpoint
ALTER TABLE `projects` ADD `last_cited_at` integer;--> statement-breakpoint
ALTER TABLE `projects` ADD `last_report_at` integer;