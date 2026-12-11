-- S-7: approvals and logs are immutable once written.
CREATE TRIGGER `logs_no_update` BEFORE UPDATE ON `logs` BEGIN SELECT RAISE(ABORT, 'logs are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `logs_no_delete` BEFORE DELETE ON `logs` BEGIN SELECT RAISE(ABORT, 'logs are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `approvals_no_update` BEFORE UPDATE ON `approvals` BEGIN SELECT RAISE(ABORT, 'approvals are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `approvals_no_delete` BEFORE DELETE ON `approvals` BEGIN SELECT RAISE(ABORT, 'approvals are append-only'); END;
