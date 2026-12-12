import { and, eq } from "drizzle-orm";
import { DryRunAdapter, type PublishAdapter } from "../adapters/types";
import { XAdapter, type XCredentials } from "../adapters/x";
import type { Db } from "../db/client";
import { connections } from "../db/schema";
import type { Env } from "../env";
import { decryptJson, encryptJson } from "../lib/crypto";
import { badRequest, conflict, notFound } from "../lib/errors";
import { getSource } from "../sources/registry";
import { writeLog } from "./audit";
import { getProject } from "./projects";

/** Adapters that need credentials, and which fields. */
export const ADAPTER_FIELDS: Record<string, string[]> = {
  x: ["apiKey", "apiSecret", "accessToken", "accessSecret"],
};

export async function listConnections(db: Db, projectId: string) {
  const rows = await db.select().from(connections).where(eq(connections.projectId, projectId));
  // Credentials never leave the server; the UI only learns whether they are set.
  return rows.map(({ encryptedCredentials, ...r }) => ({ ...r, hasCredentials: !!encryptedCredentials }));
}

export async function upsertConnection(
  db: Db,
  env: Env,
  actor: string,
  projectId: string,
  adapter: string,
  input: { params?: Record<string, unknown>; credentials?: Record<string, string>; enabled?: boolean },
) {
  const source = getSource(adapter);
  const fields = ADAPTER_FIELDS[adapter] ?? source?.credentials.fields;
  if (!fields) throw badRequest(`unknown adapter ${adapter}`);
  if (source && input.params) {
    // Sources take only the parameters they declare, as strings.
    const known = new Set(source.params.map((p) => p.key));
    input = { ...input, params: Object.fromEntries(Object.entries(input.params).filter(([k]) => known.has(k)).map(([k, v]) => [k, String(v ?? "").trim()])) };
  }
  const p = await getProject(db, projectId);
  if (p.status === "archived") throw conflict("archived projects are read-only");
  let encrypted: string | undefined;
  if (input.credentials && fields.length) {
    const missing = fields.filter((f) => !input.credentials![f]);
    if (missing.length) throw badRequest(`missing ${missing.join(", ")}`);
    if (!env.MASTER_KEY) throw badRequest("MASTER_KEY is not configured");
    encrypted = await encryptJson(env.MASTER_KEY, input.credentials);
  }
  const [existing] = await db.select().from(connections).where(and(eq(connections.projectId, projectId), eq(connections.adapter, adapter)));
  const values = {
    params: input.params ?? existing?.params ?? null,
    enabled: input.enabled ?? existing?.enabled ?? true,
    ...(encrypted ? { encryptedCredentials: encrypted } : {}),
    updatedAt: Date.now(),
  };
  // New settings deserve a fresh run: clear the schedule and any backoff.
  const reset = source ? { lastRunAt: null, retryAfter: null, failures: 0, lastError: null } : {};
  if (existing) await db.update(connections).set({ ...values, ...reset }).where(eq(connections.id, existing.id));
  else await db.insert(connections).values({ projectId, adapter, ...values });
  // P-11: credential changes are logged, never their values.
  await writeLog(db, {
    projectId,
    type: "admin_action",
    actor,
    action: encrypted ? "connection.credentials" : "connection.update",
    inputSummary: adapter,
  });
  return (await listConnections(db, projectId)).find((c) => c.adapter === adapter)!;
}

/** Builds the adapter for a channel. Outside production every adapter is a dry run. */
export async function adapterFor(db: Db, env: Env, projectId: string, channel: string): Promise<PublishAdapter> {
  if (env.ENVIRONMENT !== "production") return new DryRunAdapter(channel);
  const [c] = await db.select().from(connections).where(and(eq(connections.projectId, projectId), eq(connections.adapter, channel)));
  if (!c || !c.enabled) throw notFound(`no enabled ${channel} connection`);
  if (!c.encryptedCredentials || !env.MASTER_KEY) throw conflict(`${channel} connection has no credentials`);
  if (channel === "x") return new XAdapter(await decryptJson<XCredentials>(env.MASTER_KEY, c.encryptedCredentials));
  throw badRequest(`no adapter for ${channel}`);
}

export async function testConnection(db: Db, env: Env, projectId: string, adapter: string) {
  const a = await adapterFor(db, env, projectId, adapter);
  const account = await a.test();
  await db
    .update(connections)
    .set({ lastSuccessAt: Date.now() })
    .where(and(eq(connections.projectId, projectId), eq(connections.adapter, adapter)));
  return { ok: true, account };
}
