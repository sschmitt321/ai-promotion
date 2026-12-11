import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireProjectAccess, type AppEnv } from "../auth";
import { FACT_STATUS, LIST_ITEM_TYPE, logs } from "../db/schema";
import { AnthropicModelClient, type ModelClient } from "../agents/model";
import { badRequest } from "../lib/errors";
import {
  addListItem,
  createFacts,
  editFact,
  importFacts,
  invalidateFact,
  listFacts,
  listListItems,
  setListItemEnabled,
  verifyFact,
} from "../services/facts";

const NewFact = z.object({
  statement: z.string().min(1).max(2000),
  category: z.string().max(50).nullish(),
  sourceUrl: z.url().nullish(),
  expiresAt: z.number().int().positive().nullish(),
});

/** Tests inject a fake model client through the `modelClient` context variable. */
export type FactRouteEnv = AppEnv & { Variables: { modelClient?: ModelClient } };

function modelClient(c: { env: AppEnv["Bindings"]; get: (k: "modelClient") => ModelClient | undefined }): ModelClient {
  const injected = c.get("modelClient");
  if (injected) return injected;
  if (!c.env.ANTHROPIC_API_KEY) throw badRequest("ANTHROPIC_API_KEY is not configured");
  return new AnthropicModelClient(c.env.ANTHROPIC_API_KEY);
}

/** Mounted under /api/projects/:pid */
export const factRoutes = new Hono<FactRouteEnv>()
  .use("*", async (c, next) => {
    requireProjectAccess(c.get("user"), c.req.param("pid")!);
    await next();
  })
  .get("/facts", zValidator("query", z.object({ status: z.enum(FACT_STATUS).optional() })), async (c) =>
    c.json(await listFacts(c.get("db"), c.req.param("pid")!, c.req.valid("query").status)),
  )
  .post("/facts", zValidator("json", NewFact.extend({ verify: z.boolean().default(false) })), async (c) => {
    const { verify, ...fact } = c.req.valid("json");
    const [row] = await createFacts(c.get("db"), c.req.param("pid")!, c.get("user").email, [fact], { verify });
    return c.json(row, 201);
  })
  .post("/facts/import", zValidator("json", z.object({ text: z.string().min(1) })), async (c) => {
    const rows = await importFacts(
      { db: c.get("db"), model: modelClient(c), projectId: c.req.param("pid")!, defaultModel: c.env.DEFAULT_MODEL },
      c.get("user").email,
      c.req.valid("json").text,
    );
    return c.json(rows, 201);
  })
  .patch("/facts/:id", zValidator("json", NewFact.partial()), async (c) =>
    c.json(await editFact(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json"))),
  )
  .post("/facts/:id/verify", async (c) =>
    c.json(await verifyFact(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"))),
  )
  .post("/facts/:id/invalidate", zValidator("json", z.object({ reason: z.string().min(1) })), async (c) =>
    c.json(
      await invalidateFact(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json").reason),
    ),
  )
  .get("/lists", zValidator("query", z.object({ type: z.enum(LIST_ITEM_TYPE).optional() })), async (c) =>
    c.json(await listListItems(c.get("db"), c.req.param("pid")!, c.req.valid("query").type)),
  )
  .post("/lists", zValidator("json", z.object({ type: z.enum(LIST_ITEM_TYPE), content: z.string().min(1).max(500) })), async (c) => {
    const { type, content } = c.req.valid("json");
    return c.json(await addListItem(c.get("db"), c.req.param("pid")!, c.get("user").email, type, content), 201);
  })
  .patch("/lists/:id", zValidator("json", z.object({ enabled: z.boolean() })), async (c) =>
    c.json(
      await setListItemEnabled(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json").enabled),
    ),
  )
  .get("/logs", async (c) =>
    c.json(
      await c
        .get("db")
        .select()
        .from(logs)
        .where(and(eq(logs.projectId, c.req.param("pid")!)))
        .orderBy(desc(logs.createdAt))
        .limit(200),
    ),
  );
