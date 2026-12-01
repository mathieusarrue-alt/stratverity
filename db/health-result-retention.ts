/** Backend-only Health access windows. Offline generation, no D1 changes. */
import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const healthResultRetentionPolicy = sqliteTable("health_result_retention_policy", {
  singleton: integer("singleton").primaryKey().notNull(),
  policyVersion: text("policy_version").notNull().unique(),
  activatedAt: text("activated_at").notNull(),
  durationSeconds: integer("duration_seconds").notNull(),
}, t => [
  check("health_retention_singleton", sql`${t.singleton} = 1`),
  check("health_retention_duration", sql`${t.durationSeconds} = 2592000`),
  check("health_retention_version", sql`length(${t.policyVersion}) BETWEEN 1 AND 128`),
]);

export const healthResultRetentionWindows = sqliteTable("health_result_retention_windows", {
  attemptId: text("attempt_id").primaryKey().notNull(),
  identitySha: text("identity_sha").notNull(),
  policyVersion: text("policy_version").notNull().references(() => healthResultRetentionPolicy.policyVersion),
  state: text("state").notNull(),
  reservedAt: text("reserved_at").notNull(),
  firstAvailableAt: text("first_available_at"),
  expiresAt: text("expires_at"),
  resultSha: text("result_sha"),
}, t => [
  check("health_retention_identity", sql`length(${t.identitySha}) = 64 AND ${t.identitySha} NOT GLOB '*[^0-9a-f]*'`),
  check("health_retention_attempt", sql`length(${t.attemptId}) = 64 AND ${t.attemptId} NOT GLOB '*[^0-9a-f]*'`),
  check("health_retention_state", sql`(${t.state} IN ('LEGACY','PENDING') AND ${t.firstAvailableAt} IS NULL AND ${t.expiresAt} IS NULL AND ${t.resultSha} IS NULL) OR (${t.state} IN ('PUBLISHED','EXPIRED') AND ${t.firstAvailableAt} IS NOT NULL AND ${t.expiresAt} IS NOT NULL AND ${t.resultSha} IS NOT NULL AND length(${t.resultSha}) = 64 AND ${t.resultSha} NOT GLOB '*[^0-9a-f]*')`),
]);
