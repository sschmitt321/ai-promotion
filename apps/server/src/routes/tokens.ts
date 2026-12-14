/**
 * Personal access tokens for local agents (MCP). People manage their own tokens in the
 * web app; a token can never manage tokens (see PEOPLE_ONLY in auth.ts).
 */
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireProjectAccess, sha256Hex, TOKEN_PREFIX, type AppEnv } from "../auth";
import { apiTokens } from "../db/schema";
import { notFound } from "../lib/errors";
import { writeLog } from "../services/audit";

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return TOKEN_PREFIX + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const view = ({ tokenHash, ...t }: typeof apiTokens.$inferSelect) => t;

export const tokenRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const rows = await c
      .get("db")
      .select()
      .from(apiTokens)
      .where(and(eq(apiTokens.email, c.get("user").email), isNull(apiTokens.revokedAt)))
      .orderBy(desc(apiTokens.createdAt));
    return c.json(rows.map(view));
  })
  .post(
    "/",
    zValidator(
      "json",
      z.object({
        name: z.string().min(1).max(80),
        /** null or missing = every project the owner can open. */
        projectIds: z.array(z.string()).min(1).max(50).nullish(),
        allowApprovals: z.boolean().default(false),
      }),
    ),
    async (c) => {
      const user = c.get("user");
      const body = c.req.valid("json");
      for (const pid of body.projectIds ?? []) requireProjectAccess(user, pid);
      const token = newToken();
      const [row] = await c
        .get("db")
        .insert(apiTokens)
        .values({ email: user.email, name: body.name, tokenHash: await sha256Hex(token), prefix: token.slice(0, 10), projectIds: body.projectIds ?? null, allowApprovals: body.allowApprovals })
        .returning();
      // P-11: the token value is never logged.
      await writeLog(c.get("db"), { projectId: null, type: "admin_action", actor: user.email, action: "token.create", inputSummary: `${body.name}${body.allowApprovals ? " (approvals)" : ""}`, outputIds: [row!.id] });
      return c.json({ ...view(row!), token }, 201);
    },
  )
  .delete("/:id", async (c) => {
    const db = c.get("db");
    const user = c.get("user");
    const [t] = await db.select().from(apiTokens).where(and(eq(apiTokens.id, c.req.param("id")), eq(apiTokens.email, user.email)));
    if (!t) throw notFound("token not found");
    await db.update(apiTokens).set({ revokedAt: Date.now() }).where(eq(apiTokens.id, t.id));
    await writeLog(db, { projectId: null, type: "admin_action", actor: user.email, action: "token.revoke", outputIds: [t.id] });
    return c.json({ ok: true });
  });
