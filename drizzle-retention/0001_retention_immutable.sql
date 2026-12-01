-- Custom backend-only invariants; no legacy table is altered.
CREATE TRIGGER report_retention_policy_no_update BEFORE UPDATE ON report_retention_policy
BEGIN SELECT RAISE(ABORT, 'retention policy immutable'); END;
--> statement-breakpoint
CREATE TRIGGER report_retention_policy_no_delete BEFORE DELETE ON report_retention_policy
BEGIN SELECT RAISE(ABORT, 'retention policy immutable'); END;
--> statement-breakpoint
CREATE TRIGGER report_retention_windows_no_delete BEFORE DELETE ON report_retention_windows
BEGIN SELECT RAISE(ABORT, 'retention window immutable'); END;
--> statement-breakpoint
CREATE TRIGGER report_retention_windows_publish_only BEFORE UPDATE ON report_retention_windows
WHEN OLD.state != 'PENDING' OR NEW.state != 'PUBLISHED'
  OR NEW.job_id IS NOT OLD.job_id OR NEW.checkout_attempt_id IS NOT OLD.checkout_attempt_id
  OR NEW.identity_sha IS NOT OLD.identity_sha OR NEW.policy_version IS NOT OLD.policy_version
  OR NEW.reserved_at IS NOT OLD.reserved_at
  OR NEW.first_available_at IS NULL OR NEW.expires_at IS NULL
  OR NEW.report_sha IS NULL OR NEW.report_ids_sha IS NULL
BEGIN SELECT RAISE(ABORT, 'retention publication immutable'); END;
