import { and, eq, isNull } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Db } from "./db/client";
import { apiTokens, members } from "./db/schema";
import type { Env } from "./env";
import { forbidden } from "./lib/errors";

export type CurrentUser = {
  email: string;
  isAdmin: boolean;
  /** Projects this user is an approver on. Admins can access every project. */
  approverOf: Set<string>;
  /** Set when the request came with a personal access token (local agents over MCP). */
  token?: { id: string; projectIds: string[] | null; allowApprovals: boolean };
};

export type AppVars = { db: Db; user: CurrentUser };
export type AppEnv = { Bindings: Env; Variables: AppVars };

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

async function emailFromAccess(req: Request, env: Env): Promise<string | null> {
  if (env.ENVIRONMENT === "dev") {
    const dev = req.headers.get("x-dev-user");
    if (dev) return dev.trim().toLowerCase();
  }
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    jwksCache.set(issuer, jwks);
  }
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD });
    return typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

export async function loadUser(db: Db, env: Env, email: string): Promise<CurrentUser> {
  const rows = await db.select().from(members).where(eq(members.email, email));
  const bootstrap = (env.BOOTSTRAP_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return {
    email,
    isAdmin: bootstrap.includes(email) || rows.some((r) => r.role === "admin" && r.projectId === null),
    approverOf: new Set(rows.filter((r) => r.role === "approver" && r.projectId).map((r) => r.projectId!)),
  };
}

export const TOKEN_PREFIX = "aip_";

export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A personal access token in `Authorization: Bearer aip_...`. */
export async function userFromToken(db: Db, env: Env, header: string | null): Promise<CurrentUser | null> {
  const m = header?.match(/^Bearer\s+(aip_[A-Za-z0-9_-]{20,})$/);
  if (!m) return null;
  const [t] = await db
    .select()
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, await sha256Hex(m[1]!)), isNull(apiTokens.revokedAt)));
  if (!t) return null;
  const now = Date.now();
  // Coarse last-used stamp; one write per hour at most.
  if (!t.lastUsedAt || now - t.lastUsedAt > 3600_000) await db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, t.id));
  const user = await loadUser(db, env, t.email);
  return { ...user, token: { id: t.id, projectIds: t.projectIds ?? null, allowApprovals: t.allowApprovals } };
}

/**
 * What a token may never do (people only): change credentials, members, project setup
 * or tokens. And what it may do only with allowApprovals: anything that approves,
 * verifies, publishes or withdraws.
 */
const PEOPLE_ONLY: [string, RegExp][] = [
  ["POST", /^\/api\/projects\/?$/],
  ["PATCH", /^\/api\/projects\/[^/]+$/],
  ["POST", /^\/api\/projects\/[^/]+\/(status|members)$/],
  ["DELETE", /^\/api\/projects\/[^/]+\/members\//],
  ["PUT", /^\/api\/projects\/[^/]+\/connections\//],
  ["POST", /^\/api\/projects\/[^/]+\/topics\/rescore$/],
  ["*", /^\/api\/tokens/],
];
const APPROVALS: [string, RegExp][] = [
  ["POST", /^\/api\/projects\/[^/]+\/facts\/[^/]+\/(verify|invalidate)$/],
  ["POST", /^\/api\/projects\/[^/]+\/topics\/[^/]+\/decision$/],
  ["POST", /^\/api\/projects\/[^/]+\/drafts\/[^/]+\/(approve|return)$/],
  ["POST", /^\/api\/projects\/[^/]+\/publications\/[^/]+\/(confirm|reschedule|link|retry|withdraw)$/],
  ["POST", /^\/api\/projects\/[^/]+\/reports\/[^/]+\/suggestion$/],
];
const hit = (rules: [string, RegExp][], method: string, path: string) => rules.some(([m, re]) => (m === "*" || m === method) && re.test(path));

export function tokenCan(user: CurrentUser, method: string, path: string): "ok" | "people_only" | "needs_approvals" {
  if (!user.token) return "ok";
  if (hit(PEOPLE_ONLY, method, path)) return "people_only";
  if (!user.token.allowApprovals && hit(APPROVALS, method, path)) return "needs_approvals";
  return "ok";
}

/** S-1: Cloudflare Access authenticates (or a personal access token); the members table authorizes. */
export const authenticate = createMiddleware<AppEnv>(async (c, next) => {
  let user = await userFromToken(c.get("db"), c.env, c.req.header("authorization") ?? null);
  if (!user) {
    const email = await emailFromAccess(c.req.raw, c.env);
    if (!email) throw new HTTPException(401, { message: "not signed in" });
    user = await loadUser(c.get("db"), c.env, email);
  }
  if (!user.isAdmin && user.approverOf.size === 0) throw forbidden("no project access");
  const verdict = tokenCan(user, c.req.method, c.req.path);
  if (verdict === "people_only") throw forbidden("only a person signed in to the web app can do this");
  if (verdict === "needs_approvals") throw forbidden("this token is not allowed to approve; a person must do this in the web app");
  c.set("user", user);
  await next();
});

/** Fact verification inside a create call counts as an approval. */
export function requireApprovalRight(user: CurrentUser) {
  if (user.token && !user.token.allowApprovals) throw forbidden("this token is not allowed to approve; a person must do this in the web app");
}

export function requireAdmin(user: CurrentUser) {
  if (!user.isAdmin) throw forbidden("admin only");
}

export function requireProjectAccess(user: CurrentUser, projectId: string) {
  if (!user.isAdmin && !user.approverOf.has(projectId)) throw forbidden("no access to this project");
  if (user.token?.projectIds && !user.token.projectIds.includes(projectId)) throw forbidden("this token is limited to other projects");
}

/** Projects a user (and their token) can open; null = every project (admin, unscoped). */
export function visibleProjects(user: CurrentUser): Set<string> | null {
  const own = user.isAdmin ? null : user.approverOf;
  const scope = user.token?.projectIds ? new Set(user.token.projectIds) : null;
  if (!own) return scope;
  if (!scope) return own;
  return new Set([...own].filter((p) => scope.has(p)));
}

