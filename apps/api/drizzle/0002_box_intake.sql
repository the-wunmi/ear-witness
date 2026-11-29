CREATE TABLE `box_intake` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_id` text NOT NULL,
	`version_id` text NOT NULL,
	`name` text NOT NULL,
	`size_bytes` integer,
	`case_id` text,
	`status` text NOT NULL,
	`reason` text,
	`reported_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `box_intake_file_version_uq` ON `box_intake` (`file_id`,`version_id`);--> statement-breakpoint
CREATE INDEX `box_intake_case_idx` ON `box_intake` (`case_id`);