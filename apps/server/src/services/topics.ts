import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { TOPIC_SOURCE, TOPIC_STATUS, topics } from "../db/schema";
import { conflict, notFound } from "../lib/errors";
import { writeApproval } from "./audit";

export type TopicStatus = (typeof TOPIC_STATUS)[number];
export type TopicSource = (typeof TOPIC_SOURCE)[number];

export function listTopics(db: Db, projectId: string, statuses?: TopicStatus[]) {
  const where = statuses?.length
    ? and(eq(topics.projectId, projectId), inArray(topics.status, statuses))
    : eq(topics.projectId, projectId);
  return db.select().from(topics).where(where).orderBy(desc(topics.createdAt));
}

export async function getTopic(db: Db, projectId: string, id: string) {
  const [t] = await db.select().from(topics).where(and(eq(topics.projectId, projectId), eq(topics.id, id)));
  if (!t) throw notFound("topic not found");
  return t;
}

/** T-5: approvers can add a topic by hand (a link or one sentence). */
export async function createTopic(
  db: Db,
  projectId: string,
  actor: string,
  input: { title: string; sourceCategory: TopicSource; contentType?: string | null; angle?: string | null; targetMetric?: string | null; evidenceUrls?: string[] },
) {
  const [t] = await db
    .insert(topics)
    .values({ projectId, createdBy: actor, ...input, evidenceUrls: input.evidenceUrls ?? [] })
    .returning();
  return t!;
}

export async function decideTopic(db: Db, projectId: string, actor: string, id: string, decision: "approve" | "reject", reason?: string) {
  const t = await getTopic(db, projectId, id);
  if (t.status !== "candidate") throw conflict(`topic is ${t.status}`);
  const [u] = await db
    .update(topics)
    .set({ status: decision === "approve" ? "approved" : "rejected", updatedAt: Date.now() })
    .where(and(eq(topics.projectId, projectId), eq(topics.id, id)))
    .returning();
  await writeApproval(db, { projectId, targetType: "topic", targetId: id, actor, action: decision, reason });
  return u!;
}

export async function setTopicStatus(db: Db, projectId: string, id: string, status: TopicStatus) {
  await db.update(topics).set({ status, updatedAt: Date.now() }).where(and(eq(topics.projectId, projectId), eq(topics.id, id)));
}
