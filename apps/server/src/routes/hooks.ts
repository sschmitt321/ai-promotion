import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../auth";
import { connections } from "../db/schema";
import { ingestSignals } from "../services/signals";
import { pullSignal, releaseSignal } from "../sources/github";

async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * Webhooks from outside, authenticated by their own signatures instead of Access.
 * GitHub: set the payload URL to /api/hooks/github/<projectId>, content type JSON,
 * the secret from the project's GitHub source, and the "Releases" and "Pull requests" events.
 */
export const hookRoutes = new Hono<AppEnv>().post("/github/:pid", async (c) => {
  const db = c.get("db");
  const [conn] = await db.select().from(connections).where(and(eq(connections.projectId, c.req.param("pid")), eq(connections.adapter, "github")));
  const secret = String(conn?.params?.webhookSecret ?? "");
  const body = await c.req.text();
  const given = (c.req.header("x-hub-signature-256") ?? "").replace(/^sha256=/, "");
  // Same answer for "no such project" and "bad signature", so the endpoint reveals nothing.
  if (!conn || !conn.enabled || !secret || !given || !safeEqual(given, await hmacHex(secret, body))) return c.json({ error: "invalid signature" }, 401);

  const event = c.req.header("x-github-event");
  const payload = JSON.parse(body) as { action?: string; release?: Parameters<typeof releaseSignal>[1]; pull_request?: Parameters<typeof pullSignal>[1]; repository?: { full_name: string } };
  const repo = payload.repository?.full_name ?? String(conn.params?.repo ?? "");
  const inputs = [];
  if (event === "release" && payload.action === "published" && payload.release) inputs.push(releaseSignal(repo, payload.release));
  if (event === "pull_request" && payload.action === "closed" && payload.pull_request?.merged_at) inputs.push(pullSignal(repo, payload.pull_request));
  const stored = await ingestSignals(db, conn.projectId, "github", inputs);
  return c.json({ ok: true, stored: stored.length });
});
