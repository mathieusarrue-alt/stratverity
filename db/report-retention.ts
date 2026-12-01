/** Backend-only prospective private Audit access. Offline generation only. */
import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const reportRetentionPolicy = sqliteTable("report_retention_policy", {
  singleton: integer("singleton").primaryKey().notNull(),
  policyVersion: text("policy_version").notNull().unique(),
  activatedAt: text("activated_at").notNull(),
  durationSeconds: integer("duration_seconds").notNull(),
}, (t) => [
  check("retention_singleton", sql`${t.singleton} = 1`),
  check("retention_duration", sql`${t.durationSeconds} = 2592000`),
  check("retention_version", sql`length(${t.policyVersion}) BETWEEN 1 AND 128`),
]);

export const reportRetentionWindows = sqliteTable("report_retention_windows", {
  jobId: text("job_id").primaryKey().notNull(),
  checkoutAttemptId: text("checkout_attempt_id").notNull().unique(),
  identitySha: text("identity_sha").notNull(),
  policyVersion: text("policy_version").notNull().references(() => reportRetentionPolicy.policyVersion),
  state: text("state").notNull(),
  reservedAt: text("reserved_at").notNull(),
  firstAvailableAt: text("first_available_at"),
  expiresAt: text("expires_at"),
  reportSha: text("report_sha"),
  reportIdsSha: text("report_ids_sha"),
}, (t) => [
  check("retention_identity_sha", sql`length(${t.identitySha}) = 64 AND ${t.identitySha} NOT GLOB '*[^0-9a-f]*'`),
  check("retention_window_state", sql`(${t.state} = 'PENDING' AND ${t.firstAvailableAt} IS NULL AND ${t.expiresAt} IS NULL AND ${t.reportSha} IS NULL AND ${t.reportIdsSha} IS NULL) OR (${t.state} = 'PUBLISHED' AND ${t.firstAvailableAt} IS NOT NULL AND ${t.expiresAt} IS NOT NULL AND ${t.reportSha} IS NOT NULL AND ${t.reportIdsSha} IS NOT NULL AND length(${t.reportSha}) = 64 AND ${t.reportSha} NOT GLOB '*[^0-9a-f]*' AND length(${t.reportIdsSha}) = 64 AND ${t.reportIdsSha} NOT GLOB '*[^0-9a-f]*')`),
]);
