import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ModelClient } from "../agents/model";
import { modelClientFor } from "../agents/providers";
import type { AgentContext } from "../agents/runner";
import { requireAdmin, requireProjectAccess, type AppEnv } from "../auth";
import { CHANNELS } from "../channels/registry";
import { drafts, draftVersions, DRAFT_TYPE, facts, tasks, TOPIC_SOURCE, TOPIC_STATUS } from "../db/schema";
import { ADAPTER_FIELDS, ADAPTER_PARAMS, channelMode, listConnections, testConnection, upsertConnection } from "../services/connections";
import { approveDraft, editDraft, generateDraft, getDraft, listDrafts, returnDraft } from "../services/drafts";
import {
  confirmPublication,
  getPublication,
  listPublications,
  manualPack,
  recordManualPost,
  reschedulePublication,
  retryPublication,
  withdrawPublication,
} from "../services/publications";
import { openMissingFactTasks } from "../services/planner";
import { createTopic, decideTopic, listTopics } from "../services/topics";

type Env = AppEnv & { Variables: { modelClient?: ModelClient } };

function agentCtx(c: { env: Env["Bindings"]; get: <K extends keyof Env["Variables"]>(k: K) => Env["Variables"][K]; req: { param: (k: string) => string | undefined } }): AgentContext {
  const model: ModelClient = c.get("modelClient") ?? modelClientFor(c.env);
  return { db: c.get("db"), model, projectId: c.req.param("pid")!, defaultModel: c.env.DEFAULT_MODEL };
}

const Sentence = z.object({ text: z.string().min(1), factIds: z.array(z.string()), needsFact: z.boolean(), para: z.boolean().optional() });
const Meta = z.record(z.string(), z.string()).nullish();

/** Mounted under /api/projects/:pid */
export const contentRoutes = new Hono<Env>()
  .use("*", async (c, next) => {
    requireProjectAccess(c.get("user"), c.req.param("pid")!);
    await next();
  })
  // mode is per project: the website channel turns automatic once its repository is connected.
  .get("/channels", async (c) =>
    c.json(
      await Promise.all(
        Object.values(CHANNELS).map(async ({ id, label, types, packHints }) => ({ id, label, mode: await channelMode(c.get("db"), c.req.param("pid")!, id), types, packHints: packHints ?? [] })),
      ),
    ),
  )

  // ---------- 选题 ----------
  .get("/topics", zValidator("query", z.object({ status: z.enum(TOPIC_STATUS).optional() })), async (c) => {
    const s = c.req.valid("query").status;
    return c.json(await listTopics(c.get("db"), c.req.param("pid")!, s ? [s] : undefined));
  })
  .post(
    "/topics",
    zValidator(
      "json",
      z.object({
        title: z.string().min(1).max(300),
        sourceCategory: z.enum(TOPIC_SOURCE).default("internal"),
        contentType: z.string().max(50).nullish(),
        angle: z.string().max(1000).nullish(),
        targetMetric: z.string().max(100).nullish(),
        evidenceUrls: z.array(z.url()).max(20).optional(),
      }),
    ),
    async (c) => c.json(await createTopic(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.valid("json")), 201),
  )
  .post("/topics/:id/decision", zValidator("json", z.object({ decision: z.enum(["approve", "reject"]), reason: z.string().optional() })), async (c) => {
    const { decision, reason } = c.req.valid("json");
    const t = await decideTopic(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), decision, reason);
    if (decision === "approve") await openMissingFactTasks(c.get("db"), c.req.param("pid")!, t.id);
    return c.json(t);
  })
  .post(
    "/topics/:id/drafts",
    zValidator(
      "json",
      z.object({
        channel: z.string(),
        type: z.enum(DRAFT_TYPE),
        meta: Meta,
        parentDraftId: z.string().nullish(),
        scheduledAt: z.number().int().positive().nullish(),
      }),
    ),
    async (c) => c.json(await generateDraft(agentCtx(c), c.get("user").email, { topicId: c.req.param("id"), ...c.req.valid("json") }), 201),
  )

  // ---------- 草稿 ----------
  .get("/drafts", zValidator("query", z.object({ status: z.string().optional() })), async (c) => {
    const s = c.req.valid("query").status;
    return c.json(await listDrafts(c.get("db"), c.req.param("pid")!, s ? s.split(",") : undefined));
  })
  .get("/drafts/:id", async (c) => {
    const db = c.get("db");
    const pid = c.req.param("pid")!;
    const d = await getDraft(db, pid, c.req.param("id"));
    const cited = [...new Set(d.sentences.flatMap((s) => s.factIds))];
    const factRows = cited.length ? await db.select().from(facts).where(and(eq(facts.projectId, pid), inArray(facts.id, cited))) : [];
    const versions = await db
      .select({ version: draftVersions.version, author: draftVersions.author, createdAt: draftVersions.createdAt, sentences: draftVersions.sentences })
      .from(draftVersions)
      .where(and(eq(draftVersions.projectId, pid), eq(draftVersions.draftId, d.id)))
      .orderBy(desc(draftVersions.version));
    // D-6: short pieces derived from this one.
    const children = await db
      .select({ id: drafts.id, channel: drafts.channel, status: drafts.status, title: drafts.title })
      .from(drafts)
      .where(and(eq(drafts.projectId, pid), eq(drafts.parentDraftId, d.id)));
    return c.json({ ...d, facts: factRows, versions, children });
  })
  .patch("/drafts/:id", zValidator("json", z.object({ title: z.string().nullish(), sentences: z.array(Sentence).min(1).optional(), meta: Meta, scheduledAt: z.number().int().nullish() })), async (c) => {
    const body = c.req.valid("json");
    return c.json(await editDraft(agentCtx(c), c.get("user").email, c.req.param("id"), body));
  })
  .post("/drafts/:id/approve", zValidator("json", z.object({ scheduledAt: z.number().int().positive().nullish() })), async (c) =>
    c.json(await approveDraft(agentCtx(c), c.get("user").email, c.req.param("id"), c.req.valid("json"))),
  )
  .post("/drafts/:id/return", zValidator("json", z.object({ reason: z.string().min(1).max(2000) })), async (c) =>
    c.json(await returnDraft(agentCtx(c), c.get("user").email, c.req.param("id"), c.req.valid("json").reason)),
  )

  // ---------- 发布 ----------
  .get("/publications", async (c) => c.json(await listPublications(c.get("db"), c.req.param("pid")!)))
  .get("/publications/:id", async (c) => c.json(await getPublication(c.get("db"), c.req.param("pid")!, c.req.param("id"))))
  .get("/publications/:id/pack", async (c) => c.json(await manualPack(c.get("db"), c.req.param("pid")!, c.req.param("id"))))
  .post("/publications/:id/confirm", async (c) => c.json(await confirmPublication(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"))))
  .post("/publications/:id/reschedule", zValidator("json", z.object({ scheduledAt: z.number().int().positive() })), async (c) =>
    c.json(await reschedulePublication(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json").scheduledAt)),
  )
  .post("/publications/:id/link", zValidator("json", z.object({ url: z.url() })), async (c) =>
    c.json(await recordManualPost(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json").url)),
  )
  .post("/publications/:id/retry", async (c) => c.json(await retryPublication(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"))))
  .post("/publications/:id/withdraw", zValidator("json", z.object({ reason: z.string().min(1), deleteRemote: z.boolean().default(false) })), async (c) => {
    const { reason, deleteRemote } = c.req.valid("json");
    return c.json(await withdrawPublication(c.get("db"), c.env, c.req.param("pid")!, c.get("user").email, c.req.param("id"), reason, deleteRemote));
  })

  // ---------- 待办（A-2）与任务 ----------
  .get("/todo", async (c) => {
    const db = c.get("db");
    const pid = c.req.param("pid")!;
    const [pendingFacts, candidateTopics, reviewDrafts, openTasks, manualPosts] = await Promise.all([
      db.select().from(facts).where(and(eq(facts.projectId, pid), eq(facts.status, "pending"))).orderBy(desc(facts.seq)),
      listTopics(db, pid, ["candidate"]),
      listDrafts(db, pid, ["in_review", "deferred"]),
      db.select().from(tasks).where(and(eq(tasks.projectId, pid), inArray(tasks.status, ["open", "in_progress"]))).orderBy(desc(tasks.createdAt)),
      listDrafts(db, pid, ["awaiting_manual"]),
    ]);
    return c.json({ pendingFacts, candidateTopics, reviewDrafts, openTasks, manualPosts });
  })
  .post("/tasks/:id/done", async (c) => {
    const db = c.get("db");
    await db.update(tasks).set({ status: "done", updatedAt: Date.now() }).where(and(eq(tasks.projectId, c.req.param("pid")!), eq(tasks.id, c.req.param("id"))));
    return c.json({ ok: true });
  })

  // ---------- 渠道连接（P 权限：管理员配置，审批人只读） ----------
  .get("/connections", async (c) => c.json({ adapters: ADAPTER_FIELDS, params: ADAPTER_PARAMS, connections: await listConnections(c.get("db"), c.req.param("pid")!) }))
  // Sources keep their own "run now" (routes/signals.ts); the test below is for publishing channels.
  .put(
    "/connections/:adapter",
    zValidator("json", z.object({ params: z.record(z.string(), z.unknown()).optional(), credentials: z.record(z.string(), z.string()).optional(), enabled: z.boolean().optional() })),
    async (c) => {
      const user = c.get("user");
      requireAdmin(user);
      return c.json(await upsertConnection(c.get("db"), c.env, user.email, c.req.param("pid")!, c.req.param("adapter"), c.req.valid("json")));
    },
  )
  .post("/connections/:adapter/test", async (c) => {
    try {
      return c.json(await testConnection(c.get("db"), c.env, c.req.param("pid")!, c.req.param("adapter")));
    } catch (e) {
      return c.json({ ok: false, error: (e as Error).message }, 200);
    }
  });

