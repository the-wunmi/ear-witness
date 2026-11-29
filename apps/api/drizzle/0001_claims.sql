ALTER TABLE `cases` ADD `claim_place` text;--> statement-breakpoint
ALTER TABLE `cases` ADD `claim_unedited` integer DEFAULT false NOT NULL;