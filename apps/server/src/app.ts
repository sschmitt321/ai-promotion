import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { authenticate, type AppEnv } from "./auth";
import type { Db } from "./db/client";
import { MissingKeyError, ModelCallError, type ModelClient } from "./agents/model";
import type { Ask } from "./services/citations";
import { contentRoutes } from "./routes/content";
import { factRoutes } from "./routes/facts";
import { hookRoutes } from "./routes/hooks";
import { launchRoutes } from "./routes/launch";
import { handleMcp } from "./mcp";
import { tokenRoutes } from "./routes/tokens";
import { monitorRoutes, type MonitorVars } from "./routes/monitor";
import { projectRoutes } from "./routes/projects";
import { signalRoutes } from "./routes/signals";

export type AppDeps = {
  /** Builds the database handle for a request (D1 in Workers, node:sqlite in tests). */
  db: (env: AppEnv["Bindings"]) => Db;
  /** Optional model client override (tests). */
  modelClient?: ModelClient;
  /** Optional overrides for the citation test's web answers and for site checks (tests). */
  webAsk?: Ask;
  fetch?: typeof fetch;
};

export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnv & { Variables: { modelClient?: ModelClient } }>();

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof MissingKeyError) return c.json({ error: err.message }, 400);
    if (err instanceof ModelCallError) return c.json({ error: err.message }, 502);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, env: c.env.ENVIRONMENT }));

  // Webhooks authenticate with their own signatures, so they sit outside Access.
  const hooks = new Hono<AppEnv>();
  hooks.use("*", async (c, next) => {
    c.set("db", deps.db(c.env));
    await next();
  });
  hooks.route("/", hookRoutes);
  app.route("/api/hooks", hooks);

  const api = new Hono<AppEnv & { Variables: MonitorVars }>();
  api.use("*", async (c, next) => {
    c.set("db", deps.db(c.env));
    if (deps.modelClient) c.set("modelClient", deps.modelClient);
    if (deps.webAsk) c.set("webAsk", deps.webAsk);
    if (deps.fetch) c.set("fetchImpl", deps.fetch);
    await next();
  });
  api.use("*", authenticate);
  api.get("/me", (c) => {
    const u = c.get("user");
    return c.json({ email: u.email, isAdmin: u.isAdmin, approverOf: [...u.approverOf] });
  });
  api.route("/tokens", tokenRoutes);
  api.route("/projects", projectRoutes);
  api.route("/projects/:pid", factRoutes);
  api.route("/projects/:pid", signalRoutes);
  api.route("/projects/:pid", monitorRoutes);
  api.route("/projects/:pid", contentRoutes);
  api.route("/projects/:pid", launchRoutes);

  app.route("/api", api);

  // MCP for local agents. It authenticates with personal access tokens only, so in
  // production Access needs a bypass rule for /mcp (see README).
  app.post("/mcp", (c) => {
    let ctx: typeof c.executionCtx | undefined;
    try {
      ctx = c.executionCtx;
    } catch {
      // Tests have no execution context.
    }
    return handleMcp(c.req.raw, c.env, deps.db(c.env), (r) => Promise.resolve(app.fetch(r, c.env, ctx)));
  });
  app.on(["GET", "DELETE"], "/mcp", (c) => c.json({ error: "this server answers POST only (stateless Streamable HTTP)" }, 405));
  return app;
}
