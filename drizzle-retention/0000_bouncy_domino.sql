CREATE TABLE `report_retention_policy` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`policy_version` text NOT NULL,
	`activated_at` text NOT NULL,
	`duration_seconds` integer NOT NULL,
	CONSTRAINT "retention_singleton" CHECK("report_retention_policy"."singleton" = 1),
	CONSTRAINT "retention_duration" CHECK("report_retention_policy"."duration_seconds" = 2592000),
	CONSTRAINT "retention_version" CHECK(length("report_retention_policy"."policy_version") BETWEEN 1 AND 128)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_retention_policy_policy_version_unique` ON `report_retention_policy` (`policy_version`);--> statement-breakpoint
CREATE TABLE `report_retention_windows` (
	`job_id` text PRIMARY KEY NOT NULL,
	`checkout_attempt_id` text NOT NULL,
	`identity_sha` text NOT NULL,
	`policy_version` text NOT NULL,
	`state` text NOT NULL,
	`reserved_at` text NOT NULL,
	`first_available_at` text,
	`expires_at` text,
	`report_sha` text,
	`report_ids_sha` text,
	FOREIGN KEY (`policy_version`) REFERENCES `report_retention_policy`(`policy_version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "retention_identity_sha" CHECK(length("report_retention_windows"."identity_sha") = 64 AND "report_retention_windows"."identity_sha" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "retention_window_state" CHECK(("report_retention_windows"."state" = 'PENDING' AND "report_retention_windows"."first_available_at" IS NULL AND "report_retention_windows"."expires_at" IS NULL AND "report_retention_windows"."report_sha" IS NULL AND "report_retention_windows"."report_ids_sha" IS NULL) OR ("report_retention_windows"."state" = 'PUBLISHED' AND "report_retention_windows"."first_available_at" IS NOT NULL AND "report_retention_windows"."expires_at" IS NOT NULL AND "report_retention_windows"."report_sha" IS NOT NULL AND "report_retention_windows"."report_ids_sha" IS NOT NULL AND length("report_retention_windows"."report_sha") = 64 AND "report_retention_windows"."report_sha" NOT GLOB '*[^0-9a-f]*' AND length("report_retention_windows"."report_ids_sha") = 64 AND "report_retention_windows"."report_ids_sha" NOT GLOB '*[^0-9a-f]*'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_retention_windows_checkout_attempt_id_unique` ON `report_retention_windows` (`checkout_attempt_id`);
