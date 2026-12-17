CREATE TABLE `launch_kits` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`language` text DEFAULT 'en' NOT NULL,
	`url` text,
	`material` text DEFAULT '' NOT NULL,
	`links` text DEFAULT '[]' NOT NULL,
	`media` text DEFAULT '[]' NOT NULL,
	`platforms` text NOT NULL,
	`notes` text,
	`use_facts` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`posts` text DEFAULT '[]' NOT NULL,
	`schedule` text DEFAULT '[]' NOT NULL,
	`last_error` text,
	`generated_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `launch_kits_project` ON `launch_kits` (`project_id`,`created_at`);