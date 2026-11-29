CREATE TABLE `case_relations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` text NOT NULL,
	`related_case_id` text NOT NULL,
	`similarity` real NOT NULL,
	`offset_sec` real NOT NULL,
	`start_sec` real NOT NULL,
	`end_sec` real NOT NULL,
	`windows` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`related_case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `case_relations_case_idx` ON `case_relations` (`case_id`);--> statement-breakpoint
CREATE INDEX `case_relations_related_idx` ON `case_relations` (`related_case_id`);