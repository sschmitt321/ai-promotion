import { and, count, eq, inArray } from "drizzle-orm";
import { visibleProjects, type CurrentUser } from "../auth";
import type { Db } from "../db/client";
import { connections, facts, members, PROJECT_STATUS, projects } from "../db/schema";
import { badRequest, conflict, notFound } from "../lib/errors";
import { writeLog } from "./audit";

export type ProjectStatus = (typeof PROJECT_STATUS)[number];

/** P-4: 新建 → 试运行 → 运行中 ⇄ 暂停 → 归档 */
const TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  draft: ["trial", "archived"],
  trial: ["running", "archived"],
  running: ["paused", "archived"],
  paused: ["running", "archived"],
  archived: [],
};

export async function listProjects(db: Db, user: CurrentUser) {
  // P-10: approvers only see projects they are assigned to; a token may narrow that further.
  const visible = visibleProjects(user);
  if (!visible) return db.select().from(projects).orderBy(projects.createdAt);
  if (visible.size === 0) return [];
  return db.select().from(projects).where(inArray(projects.id, [...visible])).orderBy(projects.createdAt);
}

export async function getProject(db: Db, id: string) {
  const [p] = await db.select().from(projects).where(eq(projects.id, id));
  if (!p) throw notFound("project not found");
  return p;
}

export async function createProject(
  db: Db,
  actor: string,
  input: Pick<typeof projects.$inferInsert, "name" | "domain" | "timezone" | "contentLanguage" | "monthlyBudgetUsd">,
) {
  const [p] = await db.insert(projects).values({ ...input, status: "draft" }).returning();
  await writeLog(db, { projectId: p!.id, type: "admin_action", actor, action: "project.create", inputSummary: input.name });
  return p!;
}

export async function updateProject(
  db: Db,
  actor: string,
  id: string,
  patch: Partial<Pick<typeof projects.$inferInsert, "name" | "domain" | "timezone" | "contentLanguage" | "monthlyBudgetUsd" | "contentMix" | "agentConfig" | "scoreWeights" | "watchPages" | "metrics">>,
) {
  const before = await getProject(db, id);
  if (before.status === "archived") throw conflict("archived projects are read-only");
  const [p] = await db.update(projects).set({ ...patch, updatedAt: Date.now() }).where(eq(projects.id, id)).returning();
  await writeLog(db, { projectId: id, type: "admin_action", actor, action: "project.update", inputSummary: JSON.stringify(patch) });
  return p!;
}

export async function changeStatus(db: Db, actor: string, id: string, to: ProjectStatus) {
  const p = await getProject(db, id);
  if (!TRANSITIONS[p.status].includes(to)) throw conflict(`cannot move project from ${p.status} to ${to}`);

  if (to === "running") {
    // P-6: at least one approver and one verified fact.
    const [{ n: approverCount } = { n: 0 }] = await db
      .select({ n: count() })
      .from(members)
      .where(and(eq(members.projectId, id), eq(members.role, "approver")));
    const [{ n: factCount } = { n: 0 }] = await db
      .select({ n: count() })
      .from(facts)
      .where(and(eq(facts.projectId, id), eq(facts.status, "verified")));
    if (approverCount < 1) throw badRequest("project needs at least one approver before it can run");
    if (factCount < 1) throw badRequest("project needs at least one verified fact before it can run");
  }

  const [updated] = await db.update(projects).set({ status: to, updatedAt: Date.now() }).where(eq(projects.id, id)).returning();

  if (to === "archived") {
    // P-8 / S-8: archiving immediately voids every channel credential.
    await db
      .update(connections)
      .set({ enabled: false, encryptedCredentials: null, updatedAt: Date.now() })
      .where(eq(connections.projectId, id));
  }
  await writeLog(db, { projectId: id, type: "admin_action", actor, action: "project.status", inputSummary: `${p.status} -> ${to}` });
  return updated!;
}

export async function listMembers(db: Db, projectId: string) {
  return db.select().from(members).where(eq(members.projectId, projectId));
}

export async function addApprover(db: Db, actor: string, projectId: string, email: string) {
  const p = await getProject(db, projectId);
  if (p.status === "archived") throw conflict("archived projects are read-only");
  const normalized = email.trim().toLowerCase();
  const existing = await db
    .select()
    .from(members)
    .where(and(eq(members.projectId, projectId), eq(members.email, normalized)));
  if (existing.length) throw conflict("already a member");
  const [m] = await db.insert(members).values({ email: normalized, projectId, role: "approver" }).returning();
  await writeLog(db, { projectId, type: "admin_action", actor, action: "member.add", inputSummary: normalized });
  return m!;
}

export async function removeMember(db: Db, actor: string, projectId: string, memberId: string) {
  const [m] = await db
    .delete(members)
    .where(and(eq(members.id, memberId), eq(members.projectId, projectId)))
    .returning();
  if (!m) throw notFound("member not found");
  await writeLog(db, { projectId, type: "admin_action", actor, action: "member.remove", inputSummary: m.email });
  return m;
}
