-- Backend-only invariants; no historical Health row/table is changed.
CREATE TRIGGER health_result_retention_policy_no_update BEFORE UPDATE ON health_result_retention_policy
BEGIN SELECT RAISE(ABORT, 'health retention policy immutable'); END;
--> statement-breakpoint
CREATE TRIGGER health_result_retention_policy_no_delete BEFORE DELETE ON health_result_retention_policy
BEGIN SELECT RAISE(ABORT, 'health retention policy immutable'); END;
--> statement-breakpoint
CREATE TRIGGER health_result_retention_windows_no_delete BEFORE DELETE ON health_result_retention_windows
BEGIN SELECT RAISE(ABORT, 'health retention window immutable'); END;
--> statement-breakpoint
CREATE TRIGGER health_result_retention_windows_transitions BEFORE UPDATE ON health_result_retention_windows
WHEN NEW.attempt_id IS NOT OLD.attempt_id OR NEW.identity_sha IS NOT OLD.identity_sha
  OR NEW.policy_version IS NOT OLD.policy_version OR NEW.reserved_at IS NOT OLD.reserved_at
  OR NOT ((OLD.state = 'PENDING' AND NEW.state = 'PUBLISHED'
    AND NEW.first_available_at IS NOT NULL AND NEW.expires_at IS NOT NULL AND NEW.result_sha IS NOT NULL)
    OR (OLD.state = 'PUBLISHED' AND NEW.state = 'EXPIRED'
    AND NEW.first_available_at IS OLD.first_available_at AND NEW.expires_at IS OLD.expires_at
    AND NEW.result_sha IS OLD.result_sha))
BEGIN SELECT RAISE(ABORT, 'health retention transition forbidden'); END;
