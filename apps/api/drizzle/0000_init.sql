CREATE TABLE `analyses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` text NOT NULL,
	`engine_version` text NOT NULL,
	`result_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `analyses_case_id_unique` ON `analyses` (`case_id`);--> statement-breakpoint
CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`kind` text NOT NULL,
	`path` text NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_case_kind_uq` ON `artifacts` (`case_id`,`kind`);--> statement-breakpoint
CREATE INDEX `artifacts_case_idx` ON `artifacts` (`case_id`);--> statement-breakpoint
CREATE TABLE `case_steps` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` text NOT NULL,
	`step` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text,
	`finished_at` text,
	`duration_ms` integer,
	`detail` text,
	`error` text,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `case_steps_case_step_uq` ON `case_steps` (`case_id`,`step`);--> statement-breakpoint
CREATE TABLE `cases` (
	`id` text PRIMARY KEY NOT NULL,
	`source_type` text NOT NULL,
	`source_url` text,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`grid_requested` text NOT NULL,
	`time_hint_from` text,
	`time_hint_to` text,
	`notify` integer DEFAULT false NOT NULL,
	`grid_hz` integer,
	`enf_detected` integer,
	`headline` text,
	`verdict_json` text,
	`error_step` text,
	`error_code` text,
	`error_message` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cases_created_idx` ON `cases` ("created_at" desc,`id`);--> statement-breakpoint
CREATE INDEX `cases_status_idx` ON `cases` (`status`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`run_after` text NOT NULL,
	`lease_until` text,
	`heartbeat_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_status_run_after_idx` ON `jobs` (`status`,`run_after`);--> statement-breakpoint
CREATE INDEX `jobs_status_lease_idx` ON `jobs` (`status`,`lease_until`);--> statement-breakpoint
CREATE TABLE `media` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` text NOT NULL,
	`original_filename` text,
	`format` text,
	`duration_sec` real,
	`original_sample_rate` integer,
	`analysis_sample_rate` integer,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`fetched_via` text NOT NULL,
	`stored_path` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_case_id_unique` ON `media` (`case_id`);--> statement-breakpoint
CREATE TABLE `reference_sources` (
	`source` text PRIMARY KEY NOT NULL,
	`area` text NOT NULL,
	`title` text NOT NULL,
	`nominal_hz` integer NOT NULL,
	`days` integer DEFAULT 0 NOT NULL,
	`coverage_start` text,
	`coverage_end` text,
	`bytes` integer DEFAULT 0 NOT NULL,
	`last_sync_at` text,
	`status` text DEFAULT 'never' NOT NULL,
	`last_error` text,
	`updated_at` text NOT NULL
);
