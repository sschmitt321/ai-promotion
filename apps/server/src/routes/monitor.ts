import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { deepseekWebAnswer } from "../agents/deepseek";
import type { ModelClient } from "../agents/model";
import { modelClientFor } from "../agents/providers";
import type { AgentContext } from "../agents/runner";
import { requireProjectAccess, type AppEnv } from "../auth";
import { monitorResults, projects, tasks, TASK_STATUS } from "../db/schema";
import { badRequest, notFound } from "../lib/errors";
import { type Ask, PROVIDER, runCitationTest } from "../services/citations";
import { healthSummary, recordChecks, runSiteChecks, watchPages } from "../services/health";
import { decideSuggestion, generateReport, listReports } from "../services/report";
import { breakdown, contentTable, metricCards, tracePublication } from "../services/results";
import { getProject } from "../services/projects";

export type MonitorVars = { modelClient?: ModelClient; webAsk?: Ask; fetchImpl?: typeof fetch };
type Env = AppEnv & { Variables: MonitorVars };
type C = { env: Env["Bindings"]; get: <K extends keyof Env["Variables"]>(k: K) => Env["Variables"][K]; req: { param: (k: string) => string | undefined } };

const DAY = 24 * 3600_000;
const ctxOf = (c: C): AgentContext => ({ db: c.get("db"), model: c.get("modelClient") ?? modelClientFor(c.env), projectId: c.req.param("pid")!, defaultModel: c.env.DEFAULT_MODEL });
const fetchOf = (c: C): typeof fetch => c.get("fetchImpl") ?? ((i, init) => fetch(i, init));
export function askFor(env: Env["Bindings"], f?: typeof fetch): Ask | undefined {
  return env.DEEPSEEK_API_KEY ? (q) => deepseekWebAnswer(env.DEEPSEEK_API_KEY!, q, f) : undefined;
}

/** Site health, AI citations, results and weekly reports (M3). */
export const monitorRoutes = new Hono<Env>()
  .use("*", async (c, next) => {
    requireProjectAccess(c.get("user"), c.req.param("pid")!);
    await next();
  })
  // ---------- 站点健康 (H-1 – H-3, H-6, H-7) ----------
  .get("/health", async (c) => c.json(await healthSummary(c.get("db"), c.req.param("pid")!)))
  .post("/health/check", async (c) => {
    const db = c.get("db");
    const p = await getProject(db, c.req.param("pid")!);
    if (!p.domain) throw badRequest("set the project's domain first");
    const f = fetchOf(c);
    const now = Date.now();
    await recordChecks(db, p.id, await runSiteChecks(f, p.domain), now);
    if (p.watchPages?.length) await watchPages(db, f, p.id, p.watchPages, now);
    await db.update(projects).set({ lastCheckedAt: now }).where(eq(projects.id, p.id));
    return c.json(await healthSummary(db, p.id));
  })
  .get("/health/history", zValidator("query", z.object({ subject: z.string() })), async (c) =>
    c.json(
      await c
        .get("db")
        .select()
        .from(monitorResults)
        .where(and(eq(monitorResults.projectId, c.req.param("pid")!), eq(monitorResults.subject, c.req.valid("query").subject)))
        .orderBy(desc(monitorResults.createdAt))
        .limit(30),
    ),
  )
  .get("/search", async (c) =>
    c.json(
      await c
        .get("db")
        .select()
        .from(monitorResults)
        .where(and(eq(monitorResults.projectId, c.req.param("pid")!), eq(monitorResults.kind, "search_stats")))
        .orderBy(desc(monitorResults.createdAt))
        .limit(12),
    ),
  )
  /** H-3: foundation tasks have an owner and a status. */
  .patch("/tasks/:id", zValidator("json", z.object({ owner: z.string().max(200).nullish(), status: z.enum(TASK_STATUS).optional() })), async (c) => {
    const db = c.get("db");
    const body = c.req.valid("json");
    const [row] = await db
      .update(tasks)
      .set({ ...(body.owner !== undefined ? { owner: body.owner || null } : {}), ...(body.status ? { status: body.status } : {}), updatedAt: Date.now() })
      .where(and(eq(tasks.projectId, c.req.param("pid")!), eq(tasks.id, c.req.param("id"))))
      .returning();
    if (!row) throw notFound("task not found");
    return c.json(row);
  })
  // ---------- AI 引用测试 (H-4, H-5) ----------
  .get("/citations", async (c) => {
    const rows = await c
      .get("db")
      .select()
      .from(monitorResults)
      .where(and(eq(monitorResults.projectId, c.req.param("pid")!), eq(monitorResults.kind, "citation_test")))
      .orderBy(desc(monitorResults.createdAt))
      .limit(200);
    const runs: { runId: string; at: number; results: typeof rows }[] = [];
    for (const r of rows) {
      const id = (r.result as { runId?: string } | null)?.runId ?? r.id;
      let run = runs.find((x) => x.runId === id);
      if (!run) runs.push((run = { runId: id, at: r.createdAt, results: [] }));
      run.results.push(r);
    }
    return c.json({ provider: PROVIDER, runs: runs.slice(0, 8) });
  })
  .post("/citations/run", async (c) => {
    const ask = c.get("webAsk") ?? askFor(c.env);
    if (!ask) throw badRequest("DEEPSEEK_API_KEY is not configured");
    const out = await runCitationTest(ctxOf(c), ask, `citations.run by ${c.get("user").email}`);
    await c.get("db").update(projects).set({ lastCitedAt: Date.now() }).where(eq(projects.id, c.req.param("pid")!));
    return c.json(out);
  })
  // ---------- 效果 (E-1 – E-4, E-7) ----------
  .get("/results", zValidator("query", z.object({ days: z.coerce.number().int().min(7).max(365).default(90) })), async (c) => {
    const db = c.get("db");
    const pid = c.req.param("pid")!;
    const rows = await contentTable(db, pid, Date.now() - c.req.valid("query").days * DAY);
    return c.json({
      cards: await metricCards(db, pid),
      rows,
      bySource: breakdown(rows, "sourceCategory"),
      byType: breakdown(rows, "draftType"),
      byChannel: breakdown(rows, "channel"),
    });
  })
  .get("/results/:publicationId", async (c) => c.json(await tracePublication(c.get("db"), c.req.param("pid")!, c.req.param("publicationId"))))
  // ---------- 周报 (E-5, E-6) ----------
  .get("/reports", async (c) => c.json(await listReports(c.get("db"), c.req.param("pid")!)))
  .post("/reports/generate", async (c) => c.json(await generateReport(ctxOf(c), `report.generate by ${c.get("user").email}`), 201))
  .post("/reports/:id/suggestion", zValidator("json", z.object({ accept: z.boolean() })), async (c) =>
    c.json(await decideSuggestion(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json").accept)),
  );
