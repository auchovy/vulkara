CREATE TABLE `knowledge_file` (
	`library_id` text NOT NULL,
	`source` text NOT NULL,
	`path` text NOT NULL,
	`root` text NOT NULL,
	`size` integer NOT NULL,
	`mtime` integer NOT NULL,
	`hash` text NOT NULL,
	`signature` text NOT NULL,
	`length` integer NOT NULL,
	`synced` integer DEFAULT false NOT NULL,
	`time_updated` integer NOT NULL,
	CONSTRAINT `knowledge_file_pk` PRIMARY KEY(`library_id`, `source`)
);
--> statement-breakpoint
CREATE TABLE `knowledge_watch` (
	`library_id` text NOT NULL,
	`path` text NOT NULL,
	`time_created` integer NOT NULL,
	CONSTRAINT `knowledge_watch_pk` PRIMARY KEY(`library_id`, `path`)
);
