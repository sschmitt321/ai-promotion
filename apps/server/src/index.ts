import { createApp } from "./app";
import { makeDb } from "./db/client";
import type { Env } from "./env";
import { deferOverdueDrafts } from "./services/drafts";
import { expireDueFacts } from "./services/facts";
import { modelClientFor } from "./agents/providers";
import { collectDue } from "./services/collector";
import { expireTopics, planDue } from "./services/planner";
import { publishDue, websiteMergeDue } from "./services/publications";
import { checkDue } from "./services/health";
import { budgetAlerts } from "./services/budget";
import { collectMetricsDue } from "./services/metrics";
import { weeklyDue } from "./services/report";
import { askFor } from "./routes/monitor";

const app = createApp({ db: (env) => makeDb(env.DB) });

export default {
  fetch: app.fetch,
  /** One master cron (every 5 minutes) dispatches due work for every running project. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const db = makeDb(env.DB);
    const model = modelClientFor(env);
    const agentCtx = (projectId: string) => ({ db, model, projectId, defaultModel: env.DEFAULT_MODEL });
    // Each step is independent; one failing does not stop the others. Collection runs before planning.
    ctx.waitUntil(
      Promise.allSettled([
        expireDueFacts(db),
        deferOverdueDrafts(db),
        publishDue(db, env),
        websiteMergeDue(db, env),
        expireTopics(db),
        collectDue(db, env, { agentCtx }).then(() => planDue(db, agentCtx)),
        checkDue(db),
        budgetAlerts(db),
        collectMetricsDue(db, env),
        weeklyDue(db, env, agentCtx, { ask: askFor(env) }),
      ]).then((rs) => {
        for (const r of rs) if (r.status === "rejected") console.error("scheduled step failed", r.reason);
      }),
    );
  },
} satisfies ExportedHandler<Env>;
