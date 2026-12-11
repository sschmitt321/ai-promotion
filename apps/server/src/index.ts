import { createApp } from "./app";
import { makeDb } from "./db/client";
import type { Env } from "./env";
import { expireDueFacts } from "./services/facts";

const app = createApp({ db: (env) => makeDb(env.DB) });

export default {
  fetch: app.fetch,
  /** One master cron (every 5 minutes) dispatches due work for every running project. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const db = makeDb(env.DB);
    ctx.waitUntil(expireDueFacts(db).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
