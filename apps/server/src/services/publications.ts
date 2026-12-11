/**
 * The publisher (PRD §8 shared rules): the only code that calls channel APIs. It runs
 * from the scheduler after a person approved the draft; agents never reach it.
 */
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { getChannel } from "../channels/registry";
import type { Db } from "../db/client";
import { drafts, projects, publications, tasks } from "../db/schema";
import type { Env } from "../env";
import { conflict, notFound } from "../lib/errors";
import { writeApproval, writeLog } from "./audit";
import { adapterFor } from "./connections";
import { recheckCitations } from "./drafts";

type PubRow = typeof publications.$inferSelect;
export const MAX_ATTEMPTS = 3;

export async function getPublication(db: Db, projectId: string, id: string): Promise<PubRow> {
  const [p] = await db.select().from(publications).where(and(eq(publications.projectId, projectId), eq(publications.id, id)));
  if (!p) throw notFound("publication not found");
  return p;
}

export function listPublications(db: Db, projectId: string) {
  return db.select().from(publications).where(eq(publications.projectId, projectId)).orderBy(desc(publications.scheduledAt));
}

/** P-5: in trial, each publication needs a person to confirm it, even on auto channels. */
export async function confirmPublication(db: Db, projectId: string, actor: string, id: string) {
  const p = await getPublication(db, projectId, id);
  if (p.status !== "scheduled") throw conflict(`publication is ${p.status}`);
  await db.update(publications).set({ confirmedBy: actor, updatedAt: Date.now() }).where(eq(publications.id, id));
  await writeLog(db, { projectId, type: "admin_action", actor, action: "publication.confirm", outputIds: [id] });
  return getPublication(db, projectId, id);
}

export async function reschedulePublication(db: Db, projectId: string, actor: string, id: string, scheduledAt: number) {
  const p = await getPublication(db, projectId, id);
  if (p.status !== "scheduled") throw conflict(`publication is ${p.status}`);
  await db.update(publications).set({ scheduledAt, updatedAt: Date.now() }).where(eq(publications.id, id));
  await db.update(drafts).set({ scheduledAt, updatedAt: Date.now() }).where(eq(drafts.id, p.draftId));
  await writeLog(db, { projectId, type: "admin_action", actor, action: "publication.reschedule", outputIds: [id] });
  return getPublication(db, projectId, id);
}

/** R-3: what the approver needs to post by hand. */
export async function manualPack(db: Db, projectId: string, id: string) {
  const p = await getPublication(db, projectId, id);
  const channel = getChannel(p.channel)!;
  const [d] = await db.select({ meta: drafts.meta }).from(drafts).where(eq(drafts.id, p.draftId));
  return {
    publicationId: p.id,
    channel: channel.id,
    channelLabel: channel.label,
    title: p.title,
    body: p.body,
    target: d?.meta ?? {},
    hints: channel.packHints ?? [],
    suggestedTime: p.scheduledAt,
    status: p.status,
  };
}

/** R-4: the approver posted it and pastes the link back. */
export async function recordManualPost(db: Db, projectId: string, actor: string, id: string, url: string) {
  const p = await getPublication(db, projectId, id);
  if (getChannel(p.channel)?.mode !== "manual") throw conflict("this channel is published automatically");
  if (p.status !== "scheduled") throw conflict(`publication is ${p.status}`);
  const now = Date.now();
  await db.update(publications).set({ status: "sent", sentAt: now, externalUrl: url, confirmedBy: actor, updatedAt: now }).where(eq(publications.id, id));
  await db.update(drafts).set({ status: "published", updatedAt: now }).where(eq(drafts.id, p.draftId));
  await writeLog(db, { projectId, type: "admin_action", actor, action: "publication.manual_posted", inputSummary: url, outputIds: [id] });
  return getPublication(db, projectId, id);
}

/** R-8: mark as withdrawn; deleting the post on X needs the approver's explicit confirmation. */
export async function withdrawPublication(db: Db, env: Env, projectId: string, actor: string, id: string, reason: string, deleteRemote: boolean) {
  const p = await getPublication(db, projectId, id);
  if (!["scheduled", "sent", "collecting"].includes(p.status)) throw conflict(`publication is ${p.status}`);
  if (deleteRemote && p.externalId && getChannel(p.channel)?.mode === "auto") {
    const adapter = await adapterFor(db, env, projectId, p.channel);
    await adapter.remove?.(p.externalId);
  }
  await db.update(publications).set({ status: "withdrawn", withdrawReason: reason, updatedAt: Date.now() }).where(eq(publications.id, id));
  await writeApproval(db, { projectId, targetType: "draft", targetId: p.draftId, actor, action: "reject", reason: `withdrawn: ${reason}${deleteRemote ? " (deleted on channel)" : ""}` });
  return getPublication(db, projectId, id);
}

/**
 * Sends every due publication on auto channels (R-1, R-2). Paused and archived projects
 * send nothing (P-7). Right before sending, citations are re-checked so a fact that
 * stopped being verified never goes out.
 */
export async function publishDue(db: Db, env: Env, now = Date.now()) {
  const due = await db
    .select({ pub: publications, projectStatus: projects.status })
    .from(publications)
    .innerJoin(projects, eq(projects.id, publications.projectId))
    .where(and(eq(publications.status, "scheduled"), lte(publications.scheduledAt, now), inArray(projects.status, ["running", "trial"])));
  const results: { id: string; status: string; error?: string }[] = [];
  for (const { pub, projectStatus } of due) {
    const channel = getChannel(pub.channel);
    if (!channel || channel.mode !== "auto") continue;
    if (projectStatus === "trial" && !pub.confirmedBy) continue;

    await recheckCitations(db, pub.projectId, pub.draftId);
    const [d] = await db.select().from(drafts).where(eq(drafts.id, pub.draftId));
    const stale = d?.checks?.issues.filter((i) => i.kind === "invalid_citation" || i.kind === "missing_citation") ?? [];
    if (stale.length) {
      await db.update(publications).set({ status: "withdrawn", withdrawReason: "a cited fact is no longer verified", updatedAt: now }).where(eq(publications.id, pub.id));
      await db.update(drafts).set({ status: "in_review", updatedAt: now }).where(eq(drafts.id, pub.draftId));
      await writeLog(db, { projectId: pub.projectId, type: "agent_run", actor: "system:publisher", action: "publication.blocked_stale_fact", outputIds: [pub.id] });
      results.push({ id: pub.id, status: "blocked" });
      continue;
    }

    try {
      const adapter = await adapterFor(db, env, pub.projectId, pub.channel);
      const out = await adapter.publish({ title: pub.title, body: pub.body });
      await db
        .update(publications)
        .set({ status: "sent", sentAt: now, externalId: out.externalId, externalUrl: out.url, attempts: pub.attempts + 1, lastError: null, updatedAt: now })
        .where(eq(publications.id, pub.id));
      await db.update(drafts).set({ status: "published", updatedAt: now }).where(eq(drafts.id, pub.draftId));
      await writeLog(db, { projectId: pub.projectId, type: "agent_run", actor: "system:publisher", action: "publication.sent", inputSummary: out.url, outputIds: [pub.id] });
      results.push({ id: pub.id, status: "sent" });
    } catch (e) {
      const attempts = pub.attempts + 1;
      const error = (e as Error).message.slice(0, 500);
      const failed = attempts >= MAX_ATTEMPTS;
      await db
        .update(publications)
        .set({ attempts, lastError: error, status: failed ? "failed" : "scheduled", updatedAt: now })
        .where(eq(publications.id, pub.id));
      if (failed) {
        await db.insert(tasks).values({ projectId: pub.projectId, type: "publish_failed", title: `Publishing to ${channel.label} failed: ${error}`, relatedId: pub.id });
      }
      await writeLog(db, { projectId: pub.projectId, type: "agent_run", actor: "system:publisher", action: failed ? "publication.failed" : "publication.retry", inputSummary: error, outputIds: [pub.id] });
      results.push({ id: pub.id, status: failed ? "failed" : "retry", error });
    }
  }
  return results;
}

/** Retry a failed publication by hand (R-2 "待处理"). */
export async function retryPublication(db: Db, projectId: string, actor: string, id: string) {
  const p = await getPublication(db, projectId, id);
  if (p.status !== "failed") throw conflict(`publication is ${p.status}`);
  await db.update(publications).set({ status: "scheduled", attempts: 0, scheduledAt: Date.now(), updatedAt: Date.now() }).where(eq(publications.id, id));
  await writeLog(db, { projectId, type: "admin_action", actor, action: "publication.retry_manual", outputIds: [id] });
  return getPublication(db, projectId, id);
}
