import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ModelClient } from "../agents/model";
import { modelClientFor } from "../agents/providers";
import type { AgentContext } from "../agents/runner";
import { requireAdmin, requireProjectAccess, type AppEnv } from "../auth";
import { connections, SIGNAL_STATUS } from "../db/schema";
import { notFound } from "../lib/errors";
import { runSource } from "../services/collector";
import { mergeTopic, mixStatus, planTopics, rescoreTopics, topicEvidence } from "../services/planner";
import { listSignals, setSignalStatus } from "../services/signals";
import { importSupportLog } from "../services/support";
import { SOURCES } from "../sources/registry";

type Env = AppEnv & { Variables: { modelClient?: ModelClient } };

function agentCtx(c: { env: Env["Bindings"]; get: <K extends keyof Env["Variables"]>(k: K) => Env["Variables"][K]; req: { param: (k: string) => string | undefined } }): AgentContext {
  const model: ModelClient = c.get("modelClient") ?? modelClientFor(c.env);
  return { db: c.get("db"), model, projectId: c.req.param("pid")!, defaultModel: c.env.DEFAULT_MODEL };
}

/** Signals, sources and the topic pool (M2). */
export const signalRoutes = new Hono<Env>()
  .use("*", async (c, next) => {
    requireProjectAccess(c.get("user"), c.req.param("pid")!);
    await next();
  })
  .get("/sources", (c) =>
    c.json(Object.values(SOURCES).map(({ id, label, everyMs, params, credentials, description }) => ({ id, label, everyMs, params, credentials, description }))),
  )
  .get("/signals", zValidator("query", z.object({ status: z.enum(SIGNAL_STATUS).optional(), source: z.string().optional() })), async (c) => {
    const q = c.req.valid("query");
    return c.json(await listSignals(c.get("db"), c.req.param("pid")!, { status: q.status ? [q.status] : undefined, source: q.source }));
  })
  .post("/signals/:id/skip", async (c) => {
    await setSignalStatus(c.get("db"), c.req.param("pid")!, [c.req.param("id")], "skipped");
    return c.json({ ok: true });
  })
  .post("/signals/support", zValidator("json", z.object({ text: z.string().min(1) })), async (c) =>
    c.json(await importSupportLog(agentCtx(c), c.get("user").email, c.req.valid("json").text), 201),
  )
  /** "Test connection" for a source runs it once now (§9.3). */
  .post("/sources/:adapter/run", async (c) => {
    const db = c.get("db");
    const [conn] = await db.select().from(connections).where(and(eq(connections.projectId, c.req.param("pid")!), eq(connections.adapter, c.req.param("adapter"))));
    if (!conn) throw notFound("source is not set up");
    return c.json(await runSource(db, c.env, conn, { agentCtx: () => agentCtx(c) }));
  })
  .post("/topics/plan", async (c) => c.json(await planTopics(agentCtx(c), `topics.plan by ${c.get("user").email}`)))
  .get("/topics/mix", async (c) => c.json(await mixStatus(c.get("db"), c.req.param("pid")!)))
  .get("/topics/evidence", zValidator("query", z.object({ ids: z.string() })), async (c) =>
    c.json(await topicEvidence(c.get("db"), c.req.param("pid")!, c.req.valid("query").ids.split(",").filter(Boolean).slice(0, 100))),
  )
  .post("/topics/:id/merge", zValidator("json", z.object({ into: z.string() })), async (c) =>
    c.json(await mergeTopic(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json").into)),
  )
  .post("/topics/rescore", async (c) => {
    requireAdmin(c.get("user"));
    await rescoreTopics(c.get("db"), c.req.param("pid")!);
    return c.json({ ok: true });
  });
