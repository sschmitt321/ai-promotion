/**
 * The collector (PRD §8): runs each enabled input source on its own schedule, stores
 * deduplicated signals, and turns product changes into pending facts. It never judges
 * signal value (the planner does) and never touches verified facts.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { AgentContext } from "../agents/runner";
import type { Db } from "../db/client";
import { connections, projects, tasks } from "../db/schema";
import type { Env } from "../env";
import { decryptJson } from "../lib/crypto";
import { getSource } from "../sources/registry";
import { RateLimitedError, type SourceDef } from "../sources/types";
import { writeLog } from "./audit";
import { importFacts } from "./facts";
import { enabledListItems, ingestSignals } from "./signals";
import { importSupportLog } from "./support";

type ConnRow = typeof connections.$inferSelect;
export const RETRIES = 2;
const RETRY_DELAY = 15 * 60_000;

export type CollectorDeps = { fetch?: typeof fetch; agentCtx?: (projectId: string) => AgentContext | null };

export async function runSource(db: Db, env: Env, conn: ConnRow, deps: CollectorDeps = {}, now = Date.now()) {
  const source = getSource(conn.adapter) as SourceDef;
  const params = Object.fromEntries(Object.entries(conn.params ?? {}).map(([k, v]) => [k, String(v ?? "")]));
  const started = Date.now();
  try {
    const missing = source.params.filter((p) => p.required && !params[p.key]?.trim()).map((p) => p.label);
    if (missing.length) throw new Error(`missing ${missing.join(", ")}`);
    let credentials: Record<string, string> | null = null;
    if (conn.encryptedCredentials) {
      if (!env.MASTER_KEY) throw new Error("MASTER_KEY is not configured");
      credentials = await decryptJson<Record<string, string>>(env.MASTER_KEY, conn.encryptedCredentials);
    } else if (!source.credentials.optional) throw new Error("credentials are not set");
    const out = await source.run({
      params,
      credentials,
      cursor: conn.cursor ?? null,
      keywords: await enabledListItems(db, conn.projectId, "keyword"),
      now,
      fetch: deps.fetch ?? ((i, init) => fetch(i, init)),
    });
    const ctx = deps.agentCtx?.(conn.projectId);
    const stored = await ingestSignals(db, conn.projectId, source.id, out.signals);
    // Support tickets are grouped before the cursor moves, so a failed grouping is retried.
    if (out.supportLog) {
      if (!ctx) throw new Error("no model configured to group support tickets");
      stored.push(...(await importSupportLog(ctx, "agent:collector", out.supportLog, now, source.id)));
    }
    await db
      .update(connections)
      .set({ cursor: out.cursor, lastRunAt: now, lastSuccessAt: now, lastError: null, failures: 0, retryAfter: null, updatedAt: now })
      .where(eq(connections.id, conn.id));
    await writeLog(db, {
      projectId: conn.projectId,
      type: "agent_run",
      actor: "agent:collector",
      action: `source.${source.id}`,
      inputSummary: `${out.signals.length || (out.supportLog ? "tickets" : 0)} read, ${stored.length} new`,
      outputIds: stored.map((s) => s.id),
      durationMs: Date.now() - started,
    });
    // §8: product changes are submitted as pending facts for a person to confirm.
    for (const s of stored.filter((x) => x.kind === "product_change" && x.detail && x.status !== "alerted")) {
      if (!ctx) break;
      try {
        await importFacts(ctx, "agent:collector", s.detail!);
      } catch (e) {
        await writeLog(db, { projectId: conn.projectId, type: "agent_run", actor: "agent:collector", action: "facts.from_change failed", inputSummary: (e as Error).message.slice(0, 300), outputIds: [s.id] });
      }
    }
    return { ok: true as const, read: out.signals.length, stored: stored.length };
  } catch (e) {
    const message = (e as Error).message.slice(0, 500);
    const limited = e instanceof RateLimitedError;
    const failures = limited ? conn.failures : conn.failures + 1;
    // §8: retry twice, then record it and wait for the next scheduled run.
    const givingUp = !limited && failures > RETRIES;
    await db
      .update(connections)
      .set({
        lastError: message,
        failures: givingUp ? 0 : failures,
        lastRunAt: givingUp ? now : conn.lastRunAt,
        retryAfter: limited ? now + (e as RateLimitedError).retryAfterMs : givingUp ? null : now + RETRY_DELAY,
        updatedAt: now,
      })
      .where(eq(connections.id, conn.id));
    await writeLog(db, { projectId: conn.projectId, type: "agent_run", actor: "agent:collector", action: `source.${source.id} failed`, inputSummary: message, durationMs: Date.now() - started });
    if (givingUp) {
      await db.insert(tasks).values({ projectId: conn.projectId, type: "source_failed", title: `${source.label} failed ${RETRIES + 1} times: ${message}`.slice(0, 300), relatedId: conn.id });
    }
    return { ok: false as const, error: message };
  }
}

/** Runs every source that is due, for running and trial projects. Called from the cron. */
export async function collectDue(db: Db, env: Env, deps: CollectorDeps = {}, now = Date.now()) {
  const rows = await db
    .select({ conn: connections })
    .from(connections)
    .innerJoin(projects, eq(projects.id, connections.projectId))
    .where(and(eq(connections.enabled, true), inArray(projects.status, ["running", "trial"])));
  const results: { id: string; adapter: string; ok: boolean }[] = [];
  for (const { conn } of rows) {
    const source = getSource(conn.adapter);
    if (!source) continue;
    if (conn.retryAfter && conn.retryAfter > now) continue;
    const due = !conn.lastRunAt || conn.lastRunAt + source.everyMs <= now || (conn.retryAfter !== null && conn.retryAfter <= now);
    if (!due) continue;
    // One source failing never stops the others (§8).
    const r = await runSource(db, env, conn, deps, now);
    results.push({ id: conn.id, adapter: conn.adapter, ok: r.ok });
  }
  return results;
}
