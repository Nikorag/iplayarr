CREATE TABLE `media_source_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`external_id` text NOT NULL,
	`media_type` text NOT NULL,
	`name` text NOT NULL,
	`item_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_source_categories_unique` ON `media_source_categories` (`source_id`,`media_type`,`external_id`);--> statement-breakpoint
CREATE TABLE `media_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`config` text NOT NULL,
	`secret` text NOT NULL,
	`connection_status` text DEFAULT 'unknown' NOT NULL,
	`last_error` text,
	`last_sync_at` integer,
	`last_attempt_at` integer,
	`last_sync_result` text,
	`item_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vod_episodes` (
	`id` text PRIMARY KEY NOT NULL,
	`source_item_id` text NOT NULL,
	`external_id` text NOT NULL,
	`season` integer NOT NULL,
	`episode` integer NOT NULL,
	`title` text,
	`description` text,
	`duration_secs` integer,
	`image_url` text,
	`container_extension` text,
	`locator` text NOT NULL,
	`available` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vod_episodes_unique` ON `vod_episodes` (`source_item_id`,`external_id`);--> statement-breakpoint
CREATE INDEX `vod_episodes_order_idx` ON `vod_episodes` (`source_item_id`,`season`,`episode`);--> statement-breakpoint
CREATE TABLE `vod_items` (
	`id` text PRIMARY KEY NOT NULL,
	`media_type` text NOT NULL,
	`title` text NOT NULL,
	`title_norm` text NOT NULL,
	`original_title` text,
	`description` text,
	`poster_url` text,
	`year` integer,
	`genres` text,
	`duration_secs` integer,
	`rating` real,
	`tmdb_id` text,
	`imdb_id` text,
	`match_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vod_items_match_key_idx` ON `vod_items` (`match_key`);--> statement-breakpoint
CREATE INDEX `vod_items_title_norm_idx` ON `vod_items` (`title_norm`);--> statement-breakpoint
CREATE INDEX `vod_items_tmdb_idx` ON `vod_items` (`tmdb_id`);--> statement-breakpoint
CREATE INDEX `vod_items_imdb_idx` ON `vod_items` (`imdb_id`);--> statement-breakpoint
CREATE INDEX `vod_items_type_year_idx` ON `vod_items` (`media_type`,`year`);--> statement-breakpoint
CREATE TABLE `vod_source_items` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`item_id` text NOT NULL,
	`external_id` text NOT NULL,
	`media_type` text NOT NULL,
	`title` text NOT NULL,
	`category_external_id` text,
	`category_name` text,
	`container_extension` text,
	`locator` text NOT NULL,
	`metadata` text,
	`content_hash` text NOT NULL,
	`available` integer DEFAULT true NOT NULL,
	`last_seen_run` text,
	`unavailable_since` integer,
	`details_fetched_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vod_source_items_source_external` ON `vod_source_items` (`source_id`,`media_type`,`external_id`);--> statement-breakpoint
CREATE INDEX `vod_source_items_item_idx` ON `vod_source_items` (`item_id`);--> statement-breakpoint
CREATE INDEX `vod_source_items_source_avail_idx` ON `vod_source_items` (`source_id`,`available`);--> statement-breakpoint
CREATE INDEX `vod_source_items_category_idx` ON `vod_source_items` (`source_id`,`category_external_id`);--> statement-breakpoint
CREATE TABLE `vod_sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`trigger` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`result` text NOT NULL,
	`seen` integer DEFAULT 0 NOT NULL,
	`added` integer DEFAULT 0 NOT NULL,
	`updated` integer DEFAULT 0 NOT NULL,
	`unchanged` integer DEFAULT 0 NOT NULL,
	`removed` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	`error` text,
	`warnings` text
);
--> statement-breakpoint
CREATE INDEX `vod_sync_runs_source_idx` ON `vod_sync_runs` (`source_id`,`started_at`);