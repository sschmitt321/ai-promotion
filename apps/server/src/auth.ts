import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Db } from "./db/client";
import { members } from "./db/schema";
import type { Env } from "./env";
import { forbidden } from "./lib/errors";

export type CurrentUser = {
  email: string;
  isAdmin: boolean;
  /** Projects this user is an approver on. Admins can access every project. */
  approverOf: Set<string>;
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

/** S-1: Cloudflare Access authenticates; the members table authorizes. */
export const authenticate = createMiddleware<AppEnv>(async (c, next) => {
  const email = await emailFromAccess(c.req.raw, c.env);
  if (!email) throw new HTTPException(401, { message: "not signed in" });
  const user = await loadUser(c.get("db"), c.env, email);
  if (!user.isAdmin && user.approverOf.size === 0) throw forbidden("no project access");
  c.set("user", user);
  await next();
});

export function requireAdmin(user: CurrentUser) {
  if (!user.isAdmin) throw forbidden("admin only");
}

export function requireProjectAccess(user: CurrentUser, projectId: string) {
  if (!user.isAdmin && !user.approverOf.has(projectId)) throw forbidden("no access to this project");
}

