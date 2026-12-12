import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import type { z } from "zod";
import { type AppDeps, createApp } from "../src/app";
import type { Db } from "../src/db/client";
import * as schema from "../src/db/schema";
import type { ModelClient, ParseRequest, ParseResult } from "../src/agents/model";
import type { Env } from "../src/env";

const MIGRATIONS = join(import.meta.dirname, "..", "migrations");

/** An in-memory SQLite database with the real migrations applied, exposed through drizzle. */
export function makeTestDb(): { db: Db; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(join(MIGRATIONS, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) raw.exec(stmt);
    }
  }
  const db = drizzle(
    async (sql, params, method) => {
      const stmt = raw.prepare(sql);
      if (method === "run") {
        stmt.run(...(params as never[]));
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      const rows = stmt.all(...(params as never[])) as unknown as unknown[][];
      return { rows: method === "get" ? (rows[0] as unknown as unknown[]) : rows };
    },
    { schema },
  );
  return { db: db as unknown as Db, raw };
}

export class FakeModel implements ModelClient {
  calls: ParseRequest<z.ZodType>[] = [];
  constructor(private reply: unknown) {}
  async parse<T extends z.ZodType>(req: ParseRequest<T>): Promise<ParseResult<z.infer<T>>> {
    this.calls.push(req as ParseRequest<z.ZodType>);
    return { output: req.schema.parse(this.reply), model: req.model, inputTokens: 1000, outputTokens: 500 };
  }
}

export const ADMIN = "admin@example.com";

export function makeTestApp(opts: { model?: ModelClient; webAsk?: AppDeps["webAsk"]; fetch?: typeof fetch } = {}) {
  const { db, raw } = makeTestDb();
  const app = createApp({ db: () => db, modelClient: opts.model, webAsk: opts.webAsk, fetch: opts.fetch });
  const env: Env = {
    DB: undefined as unknown as D1Database,
    ENVIRONMENT: "dev",
    BOOTSTRAP_ADMIN_EMAILS: ADMIN,
  };
  async function call(method: string, path: string, user: string | null, body?: unknown) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (user) headers["x-dev-user"] = user;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  return { app, db, raw, env, call };
}

/** A model that answers each request through a handler, so writer and checker can reply differently. */
export class ScriptedModel implements ModelClient {
  calls: ParseRequest<z.ZodType>[] = [];
  constructor(private handler: (req: ParseRequest<z.ZodType>) => unknown) {}
  async parse<T extends z.ZodType>(req: ParseRequest<T>): Promise<ParseResult<z.infer<T>>> {
    this.calls.push(req as ParseRequest<z.ZodType>);
    return { output: req.schema.parse(this.handler(req as ParseRequest<z.ZodType>)), model: req.model, inputTokens: 1000, outputTokens: 500 };
  }
}
