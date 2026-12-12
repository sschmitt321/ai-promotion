/**
 * Topic pool (PRD §5.2): the planner turns new signals into scored candidate topics, merges
 * repeats (T-9), fast-tracks trends (T-7) and reports the content mix (T-4).
 */
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { runPlanner, type PlannerOutput } from "../agents/planner";
import { runAgent, type AgentContext } from "../agents/runner";
import type { Db } from "../db/client";
import { facts, MIX_CATEGORY, projects, signals, tasks, topics, topicSignals } from "../db/schema";
import { badRequest, conflict } from "../lib/errors";
import { writeApproval, writeLog } from "./audit";
import { recordMissingFacts } from "./drafts";
import { getProject } from "./projects";
import { enabledListItems, setSignalStatus } from "./signals";
import { getTopic } from "./topics";

export type MixCategory = (typeof MIX_CATEGORY)[number];
export const DEFAULT_MIX: Record<MixCategory, number> = { product: 0.4, tutorial: 0.3, proof: 0.2, trend: 0.1 };
export const DEFAULT_WEIGHTS = { relevance: 0.35, demand: 0.3, timeliness: 0.15, coverage: 0.2 };
export type ScoreParts = { relevance: number; demand: number; timeliness: number; coverage: number };

const DAY = 24 * 3600_000;
const MAX_SIGNALS = 50;
const MAX_NEW_TOPICS = 8;

/** T-3: weighted score out of 100; weights need not sum to 1. */
export function scoreOf(parts: ScoreParts, weights: Partial<ScoreParts> | null | undefined) {
  const w = { ...DEFAULT_WEIGHTS, ...(weights ?? {}) };
  const total = w.relevance + w.demand + w.timeliness + w.coverage || 1;
  const s = (parts.relevance * w.relevance + parts.demand * w.demand + parts.timeliness * w.timeliness + parts.coverage * w.coverage) / total;
  return Math.round(s * 1000) / 10;
}

export function coverageOf(factCount: number, missingCount: number) {
  return factCount + missingCount === 0 ? 0 : factCount / (factCount + missingCount);
}

/** Midnight at the end of the project's local day (T-7 expiry). */
export function endOfLocalDay(now: number, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(now))
      .map((p) => [p.type, p.value]),
  );
  const sinceMidnight = ((Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000 + (now % 1000);
  return now - sinceMidnight + DAY;
}

/** T-4: target share per category against what was approved in the last 30 days. */
export async function mixStatus(db: Db, projectId: string, now = Date.now()) {
  const p = await getProject(db, projectId);
  const target = { ...DEFAULT_MIX, ...((p.contentMix ?? {}) as Partial<Record<MixCategory, number>>) };
  const rows = await db
    .select({ mix: topics.mixCategory })
    .from(topics)
    .where(and(eq(topics.projectId, projectId), inArray(topics.status, ["approved", "writing", "done"]), gte(topics.updatedAt, now - 30 * DAY)));
  const counted = rows.filter((r) => r.mix);
  const total = counted.length;
  return MIX_CATEGORY.map((category) => {
    const count = counted.filter((r) => r.mix === category).length;
    const actual = total ? count / total : 0;
    const diff = actual - target[category];
    return { category, target: target[category], actual, count, state: total < 3 ? ("ok" as const) : diff < -0.1 ? ("short" as const) : diff > 0.1 ? ("over" as const) : ("ok" as const) };
  });
}

/** Runs the planner over the project's new signals and stores the candidate topics. */
export async function planTopics(ctx: AgentContext, trigger: string, now = Date.now()) {
  const { db, projectId } = ctx;
  const project = await getProject(db, projectId);
  const fresh = await db
    .select()
    .from(signals)
    .where(and(eq(signals.projectId, projectId), eq(signals.status, "new")))
    .orderBy(desc(signals.occurredAt))
    .limit(MAX_SIGNALS);
  await db.update(projects).set({ lastPlannedAt: now }).where(eq(projects.id, projectId));
  if (!fresh.length) return { created: [], merged: 0 };

  const verified = await db.select({ id: facts.id, seq: facts.seq, statement: facts.statement }).from(facts).where(and(eq(facts.projectId, projectId), eq(facts.status, "verified"))).orderBy(facts.seq);
  const open = await db
    .select({ id: topics.id, title: topics.title, evidenceUrls: topics.evidenceUrls })
    .from(topics)
    .where(and(eq(topics.projectId, projectId), inArray(topics.status, ["candidate", "approved", "writing"])))
    .orderBy(desc(topics.createdAt))
    .limit(40);
  const mix = await mixStatus(db, projectId, now);
  const sigRef = new Map(fresh.map((s, i) => [`S-${i + 1}`, s]));
  const topicRef = new Map(open.map((t, i) => [`T-${i + 1}`, t]));
  const factRef = new Map(verified.map((f) => [`F-${f.seq}`, f.id]));

  const out: PlannerOutput = await runAgent(ctx, "planner", trigger, `${fresh.length} new signals`, async (model) => {
    const res = await runPlanner(ctx.model, model, {
      projectName: project.name,
      language: project.contentLanguage,
      signals: fresh.map((s, i) => ({ ref: `S-${i + 1}`, source: s.source, kind: s.kind, summary: s.summary, detail: s.detail })),
      keywords: await enabledListItems(db, projectId, "keyword"),
      questions: await enabledListItems(db, projectId, "question"),
      facts: verified.map((f) => ({ ref: `F-${f.seq}`, statement: f.statement })),
      openTopics: open.map((t, i) => ({ ref: `T-${i + 1}`, title: t.title })),
      mix: mix.map((m) => ({ category: m.category, target: m.target, actual: m.actual })),
    });
    return { result: res.output, outputIds: [], usedModel: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens };
  });

  const used = new Set<string>();
  const pick = (refs: string[]) => [...new Set(refs.map((r) => r.trim().toUpperCase()))].map((r) => sigRef.get(r)).filter((s): s is NonNullable<typeof s> => !!s);
  const urlsOf = (ss: { url: string | null }[]) => ss.map((s) => s.url).filter((u): u is string => !!u);

  // T-9: evidence for existing topics.
  let merged = 0;
  for (const m of out.merges) {
    const t = topicRef.get(m.topic.trim().toUpperCase());
    const ss = pick(m.signals);
    if (!t || !ss.length) continue;
    await linkSignals(db, projectId, t.id, ss.map((s) => s.id));
    await db.update(topics).set({ evidenceUrls: [...new Set([...(t.evidenceUrls ?? []), ...urlsOf(ss)])], updatedAt: now }).where(eq(topics.id, t.id));
    ss.forEach((s) => used.add(s.id));
    merged++;
  }

  const created: (typeof topics.$inferSelect)[] = [];
  for (const t of out.topics.slice(0, MAX_NEW_TOPICS)) {
    const ss = pick(t.signals);
    if (!ss.length) continue; // Every topic needs evidence (T-2).
    const factIds = [...new Set(t.facts.map((r) => factRef.get(r.trim().toUpperCase())).filter((x): x is string => !!x))];
    const parts: ScoreParts = { relevance: t.relevance, demand: t.demand, timeliness: t.timeliness, coverage: coverageOf(factIds.length, t.missingFacts.length) };
    const trend = t.sourceCategory === "external_trend";
    const [row] = await db
      .insert(topics)
      .values({
        projectId,
        title: t.title.slice(0, 300),
        sourceCategory: t.sourceCategory,
        mixCategory: t.mixCategory,
        contentType: t.contentType,
        angle: t.angle,
        targetMetric: t.targetMetric,
        evidenceUrls: [...new Set(urlsOf(ss))],
        score: scoreOf(parts, project.scoreWeights as Partial<ScoreParts> | null),
        scoreParts: parts,
        factCoverage: { factIds, missing: t.missingFacts.slice(0, 10) },
        expiresAt: trend ? endOfLocalDay(now, project.timezone) : null,
        createdBy: "agent:planner",
      })
      .returning();
    await linkSignals(db, projectId, row!.id, ss.map((s) => s.id));
    ss.forEach((s) => used.add(s.id));
    created.push(row!);
    // T-7: trends reach the approver at once and lapse at the end of the day.
    if (trend) await db.insert(tasks).values({ projectId, type: "trend_topic", title: `Trend topic, approve today: ${row!.title}`.slice(0, 300), relatedId: row!.id });
  }

  await setSignalStatus(db, projectId, [...used], "used");
  await setSignalStatus(db, projectId, fresh.filter((s) => !used.has(s.id)).map((s) => s.id), "skipped");
  await writeLog(db, { projectId, type: "agent_run", actor: "agent:planner", action: "topics.planned", inputSummary: `${created.length} new, ${merged} merged`, outputIds: created.map((t) => t.id) });
  return { created, merged };
}

async function linkSignals(db: Db, projectId: string, topicId: string, signalIds: string[]) {
  for (const signalId of signalIds) await db.insert(topicSignals).values({ projectId, topicId, signalId }).onConflictDoNothing();
}

const TREND_COOLDOWN = 30 * 60_000;

/**
 * Daily run per project, plus a quick run when fresh discussion signals arrive (T-7).
 * Paused and archived projects are skipped.
 */
export async function planDue(db: Db, ctxFor: (projectId: string) => AgentContext | null, now = Date.now()) {
  const rows = await db.select().from(projects).where(inArray(projects.status, ["running", "trial"]));
  const results: { projectId: string; created: number; error?: string }[] = [];
  for (const p of rows) {
    const daily = !p.lastPlannedAt || now - p.lastPlannedAt >= DAY - 10 * 60_000;
    let trendy = false;
    if (!daily && now - p.lastPlannedAt! >= TREND_COOLDOWN) {
      const [hot] = await db
        .select({ id: signals.id })
        .from(signals)
        .where(and(eq(signals.projectId, p.id), eq(signals.status, "new"), eq(signals.kind, "discussion"), gte(signals.occurredAt, now - DAY)))
        .limit(1);
      trendy = !!hot;
    }
    if (!daily && !trendy) continue;
    const ctx = ctxFor(p.id);
    if (!ctx) continue;
    try {
      const r = await planTopics(ctx, daily ? "schedule.daily" : "schedule.trend", now);
      results.push({ projectId: p.id, created: r.created.length });
    } catch (e) {
      results.push({ projectId: p.id, created: 0, error: (e as Error).message });
    }
  }
  return results;
}

/** T-7: candidate trend topics not approved by the end of their day expire. */
export async function expireTopics(db: Db, now = Date.now()) {
  return db
    .update(topics)
    .set({ status: "expired", updatedAt: now })
    .where(and(eq(topics.status, "candidate"), lte(topics.expiresAt, now)))
    .returning({ id: topics.id });
}

/** T-5/T-9: merge one topic into another, keeping all evidence. */
export async function mergeTopic(db: Db, projectId: string, actor: string, id: string, intoId: string) {
  if (id === intoId) throw badRequest("cannot merge a topic into itself");
  const from = await getTopic(db, projectId, id);
  const into = await getTopic(db, projectId, intoId);
  for (const t of [from, into]) if (!["candidate", "approved"].includes(t.status)) throw conflict(`topic is ${t.status}`);
  const links = await db.select({ signalId: topicSignals.signalId }).from(topicSignals).where(eq(topicSignals.topicId, id));
  await linkSignals(db, projectId, intoId, links.map((l) => l.signalId));
  const missing = [...new Set([...(into.factCoverage?.missing ?? []), ...(from.factCoverage?.missing ?? [])])];
  const factIds = [...new Set([...(into.factCoverage?.factIds ?? []), ...(from.factCoverage?.factIds ?? [])])];
  await db
    .update(topics)
    .set({
      evidenceUrls: [...new Set([...(into.evidenceUrls ?? []), ...(from.evidenceUrls ?? [])])],
      factCoverage: { factIds, missing },
      score: Math.max(into.score ?? 0, from.score ?? 0) || into.score,
      // Only a merge of two trends keeps a deadline (the later one).
      expiresAt: into.expiresAt && from.expiresAt ? Math.max(into.expiresAt, from.expiresAt) : null,
      updatedAt: Date.now(),
    })
    .where(eq(topics.id, intoId));
  await db.update(topics).set({ status: "merged", mergedInto: intoId, updatedAt: Date.now() }).where(eq(topics.id, id));
  await writeApproval(db, { projectId, targetType: "topic", targetId: id, actor, action: "merge", reason: `into ${intoId}` });
  return getTopic(db, projectId, intoId);
}

/** T-6: approving a topic with missing facts opens "facts to add" tasks before any writing. */
export async function openMissingFactTasks(db: Db, projectId: string, topicId: string) {
  const t = await getTopic(db, projectId, topicId);
  if (t.factCoverage?.missing.length) await recordMissingFacts(db, projectId, topicId, t.factCoverage.missing);
}

/** Recompute stored scores after the weights change. */
export async function rescoreTopics(db: Db, projectId: string) {
  const p = await getProject(db, projectId);
  const rows = await db.select().from(topics).where(and(eq(topics.projectId, projectId), eq(topics.status, "candidate")));
  for (const t of rows) {
    if (!t.scoreParts) continue;
    await db.update(topics).set({ score: scoreOf(t.scoreParts, p.scoreWeights as Partial<ScoreParts> | null) }).where(eq(topics.id, t.id));
  }
}

export async function topicEvidence(db: Db, projectId: string, topicIds: string[]) {
  if (!topicIds.length) return [];
  return db
    .select({ topicId: topicSignals.topicId, id: signals.id, source: signals.source, kind: signals.kind, summary: signals.summary, url: signals.url, occurredAt: signals.occurredAt })
    .from(topicSignals)
    .innerJoin(signals, eq(signals.id, topicSignals.signalId))
    .where(and(eq(topicSignals.projectId, projectId), inArray(topicSignals.topicId, topicIds)));
}

