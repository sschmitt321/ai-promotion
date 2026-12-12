import { and, eq, gte, inArray, isNotNull, sum } from "drizzle-orm";
import type { Db } from "../db/client";
import { projects, tasks, usage } from "../db/schema";
import { writeLog } from "./audit";
import { getProject } from "./projects";

export function monthStart(now = new Date()): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
}

export async function monthlySpend(db: Db, projectId: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ total: sum(usage.amountUsd) })
    .from(usage)
    .where(and(eq(usage.projectId, projectId), gte(usage.createdAt, monthStart(now))));
  return Number(row?.total ?? 0);
}

/** P-9: at 100% of the monthly budget, automatic generation stops. */
export async function budgetState(db: Db, projectId: string, now = new Date()) {
  const p = await getProject(db, projectId);
  const spent = await monthlySpend(db, projectId, now);
  const limit = p.monthlyBudgetUsd;
  const ratio = limit && limit > 0 ? spent / limit : 0;
  return { spent, limit, ratio, warn: ratio >= 0.8, exhausted: limit != null && ratio >= 1 };
}

/**
 * P-9: tell the admins once a month when a project passes 80% and 100% of its budget.
 * At 100% automatic generation stops (runAgent refuses); approved posts still go out.
 */
export async function budgetAlerts(db: Db, now = Date.now()) {
  const rows = await db
    .select()
    .from(projects)
    .where(and(inArray(projects.status, ["running", "trial", "paused"]), isNotNull(projects.monthlyBudgetUsd)));
  const month = new Date(monthStart(new Date(now))).toISOString().slice(0, 7);
  for (const p of rows) {
    const b = await budgetState(db, p.id, new Date(now));
    const level = b.exhausted ? 100 : b.warn ? 80 : 0;
    if (!level) continue;
    const relatedId = `budget:${month}:${level}`;
    const [seen] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.projectId, p.id), eq(tasks.type, "budget"), eq(tasks.relatedId, relatedId)));
    if (seen) continue;
    const used = `${b.spent.toFixed(2)} of ${(b.limit ?? 0).toFixed(2)} USD`;
    const title =
      level === 100
        ? `Budget used up (${used}): new topics and drafts are paused until next month or a higher budget. Approved posts still go out.`
        : `80% of this month's budget used (${used})`;
    await db.insert(tasks).values({ projectId: p.id, type: "budget", title, relatedId, createdAt: now, updatedAt: now });
    await writeLog(db, { projectId: p.id, type: "agent_run", actor: "system:budget", action: `budget.${level}`, inputSummary: used });
  }
}
