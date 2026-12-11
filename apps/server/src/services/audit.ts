import type { Db } from "../db/client";
import { approvals, logs } from "../db/schema";

type LogInput = typeof logs.$inferInsert;
type ApprovalInput = typeof approvals.$inferInsert;

/** P-11 / S-7: every admin action and agent run lands here. The table is append-only. */
export function writeLog(db: Db, entry: LogInput) {
  return db.insert(logs).values(entry);
}

/** A-6: every approval-type action records who, when and the before/after diff. */
export function writeApproval(db: Db, entry: ApprovalInput) {
  return db.insert(approvals).values(entry);
}
