import { createApp } from "./app";
import { makeDb } from "./db/client";
import type { Env } from "./env";
import { deferOverdueDrafts } from "./services/drafts";
import { expireDueFacts } from "./services/facts";
import { publishDue } from "./services/publications";

const app = createApp({ db: (env) => makeDb(env.DB) });

export default {
  fetch: app.fetch,
  /** One master cron (every 5 minutes) dispatches due work for every running project. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const db = makeDb(env.DB);
    // Each step is independent; one failing does not stop the others.
    ctx.waitUntil(
      Promise.allSettled([expireDueFacts(db), deferOverdueDrafts(db), publishDue(db, env)]).then((rs) => {
        for (const r of rs) if (r.status === "rejected") console.error("scheduled step failed", r.reason);
      }),
    );
  },
} satisfies ExportedHandler<Env>;
