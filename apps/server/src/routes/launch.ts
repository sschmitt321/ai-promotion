import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { requireProjectAccess, type AppEnv } from "../auth";
import type { ModelClient } from "../agents/model";
import { modelClientFor } from "../agents/providers";
import { createKit, deleteKit, generateKit, getKit, listKits, updateKit, updatePost } from "../services/launch";

type Env = AppEnv & { Variables: { modelClient?: ModelClient } };

const Url = z.url().startsWith("http").max(2000);
const KitInput = z.object({
  name: z.string().min(1).max(120),
  language: z.string().min(2).max(20).optional(),
  url: Url.nullish(),
  material: z.string().max(200_000).optional(),
  links: z.array(z.object({ label: z.string().max(80), url: Url })).max(30).optional(),
  media: z.array(z.object({ name: z.string().min(1).max(200), note: z.string().max(300).nullish() })).max(30).optional(),
  platforms: z.object({ hn: z.boolean(), x: z.boolean(), subreddits: z.array(z.string().max(40)).max(10) }),
  notes: z.string().max(5000).nullish(),
  useFacts: z.boolean().optional(),
});
const PostPatch = z.object({
  title: z.string().max(300).nullish(),
  url: Url.nullish(),
  body: z.string().max(40_000).nullish(),
  parts: z.array(z.object({ text: z.string().max(4000), media: z.string().max(200).nullable() })).max(25).optional(),
  posted: z.boolean().optional(),
  postedUrl: Url.nullish(),
});

/** Mounted under /api/projects/:pid */
export const launchRoutes = new Hono<Env>()
  .use("*", async (c, next) => {
    requireProjectAccess(c.get("user"), c.req.param("pid")!);
    await next();
  })
  .get("/launch-kits", async (c) => c.json(await listKits(c.get("db"), c.req.param("pid")!)))
  .post("/launch-kits", zValidator("json", KitInput), async (c) =>
    c.json(await createKit(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.valid("json")), 201),
  )
  .get("/launch-kits/:id", async (c) => c.json(await getKit(c.get("db"), c.req.param("pid")!, c.req.param("id"))))
  .patch("/launch-kits/:id", zValidator("json", KitInput.partial()), async (c) =>
    c.json(await updateKit(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.valid("json"))),
  )
  .delete("/launch-kits/:id", async (c) => c.json(await deleteKit(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"))))
  .post("/launch-kits/:id/generate", zValidator("json", z.object({ instruction: z.string().max(2000).nullish() }).default({})), async (c) => {
    const ctx = {
      db: c.get("db"),
      model: c.get("modelClient") ?? modelClientFor(c.env),
      projectId: c.req.param("pid")!,
      defaultModel: c.env.DEFAULT_MODEL,
    };
    return c.json(await generateKit(ctx, c.get("user").email, c.req.param("id"), c.req.valid("json").instruction));
  })
  .patch("/launch-kits/:id/posts/:postId", zValidator("json", PostPatch), async (c) =>
    c.json(await updatePost(c.get("db"), c.req.param("pid")!, c.get("user").email, c.req.param("id"), c.req.param("postId"), c.req.valid("json"))),
  );
