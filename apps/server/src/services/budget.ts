import { and, eq, gte, sum } from "drizzle-orm";
import type { Db } from "../db/client";
import { usage } from "../db/schema";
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
export async function budgetState(db: Db, projectId: string) {
  const p = await getProject(db, projectId);
  const spent = await monthlySpend(db, projectId);
  const limit = p.monthlyBudgetUsd;
  const ratio = limit && limit > 0 ? spent / limit : 0;
  return { spent, limit, ratio, warn: ratio >= 0.8, exhausted: limit != null && ratio >= 1 };
}
