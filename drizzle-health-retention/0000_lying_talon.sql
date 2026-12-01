CREATE TABLE `health_result_retention_policy` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`policy_version` text NOT NULL,
	`activated_at` text NOT NULL,
	`duration_seconds` integer NOT NULL,
	CONSTRAINT "health_retention_singleton" CHECK("health_result_retention_policy"."singleton" = 1),
	CONSTRAINT "health_retention_duration" CHECK("health_result_retention_policy"."duration_seconds" = 2592000),
	CONSTRAINT "health_retention_version" CHECK(length("health_result_retention_policy"."policy_version") BETWEEN 1 AND 128)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `health_result_retention_policy_policy_version_unique` ON `health_result_retention_policy` (`policy_version`);--> statement-breakpoint
CREATE TABLE `health_result_retention_windows` (
	`attempt_id` text PRIMARY KEY NOT NULL,
	`identity_sha` text NOT NULL,
	`policy_version` text NOT NULL,
	`state` text NOT NULL,
	`reserved_at` text NOT NULL,
	`first_available_at` text,
	`expires_at` text,
	`result_sha` text,
	FOREIGN KEY (`policy_version`) REFERENCES `health_result_retention_policy`(`policy_version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "health_retention_identity" CHECK(length("health_result_retention_windows"."identity_sha") = 64 AND "health_result_retention_windows"."identity_sha" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "health_retention_attempt" CHECK(length("health_result_retention_windows"."attempt_id") = 64 AND "health_result_retention_windows"."attempt_id" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "health_retention_state" CHECK(("health_result_retention_windows"."state" IN ('LEGACY','PENDING') AND "health_result_retention_windows"."first_available_at" IS NULL AND "health_result_retention_windows"."expires_at" IS NULL AND "health_result_retention_windows"."result_sha" IS NULL) OR ("health_result_retention_windows"."state" IN ('PUBLISHED','EXPIRED') AND "health_result_retention_windows"."first_available_at" IS NOT NULL AND "health_result_retention_windows"."expires_at" IS NOT NULL AND "health_result_retention_windows"."result_sha" IS NOT NULL AND length("health_result_retention_windows"."result_sha") = 64 AND "health_result_retention_windows"."result_sha" NOT GLOB '*[^0-9a-f]*'))
);
