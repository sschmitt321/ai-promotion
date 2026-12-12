/**
 * Weekly monitor run (PRD §7.2 E-5, E-6, §8): search numbers, the citation test, then the
 * weekly report. Weight suggestions wait for an approver; the agent never applies them.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { REPORT_SYSTEM, ReportOutput } from "../agents/monitor";
import { type AgentContext, runAgent } from "../agents/runner";
import type { Db } from "../db/client";
import { monitorResults, projects, publications, tasks, topics } from "../db/schema";
import type { Env } from "../env";
import { conflict, notFound } from "../lib/errors";
import { writeApproval, writeLog } from "./audit";
import { type Ask, runCitationTest } from "./citations";
import { healthSummary } from "./health";
import { mixStatus, rescoreTopics } from "./planner";
import { getProject } from "./projects";
import { breakdown, citationRate, type ContentRow, contentTable } from "./results";
import { searchStats } from "./search";

const DAY = 24 * 3600_000;

type Suggestion = NonNullable<ReportOutput["weightSuggestion"]> & { status: "pending" | "applied" | "dismissed"; decidedBy?: string };
export type WeeklyReport = {
  period: { start: number; end: number };
  stats: { published: number; previousPublished: number; impressions: number; previousImpressions: number; engagements: number; previousEngagements: number };
  best: ContentRow[];
  worst: ContentRow[];
  bySource: ReturnType<typeof breakdown>;
  byType: ReturnType<typeof breakdown>;
  byChannel: ReturnType<typeof breakdown>;
  narrative: Omit<ReportOutput, "weightSuggestion">;
  suggestion: Suggestion | null;
  weightsBefore: Record<string, number> | null;
};

const total = (rows: ContentRow[], k: "impressions" | "engagements") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const line = (r: ContentRow) => `${r.channel} ${r.draftType} "${(r.topicTitle ?? r.title).slice(0, 80)}" source=${r.sourceCategory ?? "manual"}: ${r.impressions ?? "?"} impressions, ${r.clicks ?? "?"} clicks, ${r.engagements ?? "?"} interactions`;

export async function generateReport(ctx: AgentContext, trigger: string, now = Date.now()) {
  const db = ctx.db;
  const project = await getProject(db, ctx.projectId);
  const start = now - 7 * DAY;
  const week = await contentTable(db, ctx.projectId, start, now);
  const prev = await contentTable(db, ctx.projectId, start - 7 * DAY, start);
  // Older posts count toward source performance too, so a weight suggestion sees more than one week.
  const quarter = await contentTable(db, ctx.projectId, now - 90 * DAY, now);
  const measured = week.filter((r) => r.engagements !== null).sort((a, b) => (b.engagements ?? 0) - (a.engagements ?? 0));
  const best = measured.slice(0, 3);
  const worst = measured.length > 3 ? measured.slice(-3).reverse() : [];
  const bySource = breakdown(quarter, "sourceCategory");
  const byType = breakdown(week, "draftType");
  const byChannel = breakdown(week, "channel");
  const health = await healthSummary(db, ctx.projectId);
  const rate = await citationRate(db, ctx.projectId);
  const [search, searchPrev] = await db
    .select()
    .from(monitorResults)
    .where(and(eq(monitorResults.projectId, ctx.projectId), eq(monitorResults.kind, "search_stats")))
    .orderBy(desc(monitorResults.createdAt))
    .limit(2);
  const openTasks = await db
    .select({ type: tasks.type })
    .from(tasks)
    .where(and(eq(tasks.projectId, ctx.projectId), inArray(tasks.status, ["open", "in_progress"])));
  const failedPubs = await db
    .select({ id: publications.id })
    .from(publications)
    .where(and(eq(publications.projectId, ctx.projectId), eq(publications.status, "failed")));
  const candidates = await db
    .select()
    .from(topics)
    .where(and(eq(topics.projectId, ctx.projectId), eq(topics.status, "candidate")))
    .orderBy(desc(topics.score))
    .limit(15);
  const refs = new Map(candidates.map((t, i) => [`T-${i + 1}`, t.id]));
  const mix = await mixStatus(db, ctx.projectId, now);
  const stats = {
    published: week.length,
    previousPublished: prev.length,
    impressions: total(week, "impressions"),
    previousImpressions: total(prev, "impressions"),
    engagements: total(week, "engagements"),
    previousEngagements: total(prev, "engagements"),
  };
  const counts = (type: string) => openTasks.filter((t) => t.type === type).length;
  const user = [
    `Project: ${project.name}. Week ending ${new Date(now).toISOString().slice(0, 10)}.`,
    `<stats>\nThis week: ${stats.published} posts, ${stats.impressions} impressions, ${stats.engagements} interactions.\nLast week: ${stats.previousPublished} posts, ${stats.previousImpressions} impressions, ${stats.previousEngagements} interactions.\n</stats>`,
    `<posts>\n${measured.map(line).join("\n") || "(no measured posts)"}\n${week.filter((r) => r.engagements === null).length} posts have no numbers yet.\n</posts>`,
    `<by_source last_90_days>\n${bySource.map((b) => `${b.key}: ${b.posts} posts, ${b.measured} measured, ${b.engagements} interactions, ${b.impressions} impressions`).join("\n") || "(none)"}\n</by_source>`,
    `<by_type>\n${byType.map((b) => `${b.key}: ${b.posts} posts, ${b.engagements} interactions`).join("\n") || "(none)"}\n</by_type>`,
    `<by_channel>\n${byChannel.map((b) => `${b.key}: ${b.posts} posts, ${b.engagements} interactions`).join("\n") || "(none)"}\n</by_channel>`,
    `<site_health>\n${health.checks.map((c) => `${c.label}: ${c.latest ? `${c.latest.status} (${c.latest.summary})` : "not checked"}`).join("\n")}\nOpen foundation tasks: ${counts("foundation_fix")}. Corrections to make: ${counts("correction")}. Failed posts: ${failedPubs.length}.\n</site_health>`,
    `<ai_answers>\nShare of AI answers mentioning the project: ${rate.current ?? "not tested"}${rate.current !== null ? "%" : ""}${rate.previous !== null ? ` (previous run ${rate.previous}%)` : ""}.\n</ai_answers>`,
    `<search>\n${search ? `${search.summary}${searchPrev ? `; previous week: ${searchPrev.summary}` : ""}` : "(Search Console not connected)"}\n</search>`,
    `<content_mix>\n${mix.map((m) => `${m.category}: ${Math.round(m.actual * 100)}% of ${Math.round(m.target * 100)}% target`).join("\n")}\n</content_mix>`,
    `<weights>\n${JSON.stringify(project.scoreWeights ?? { relevance: 0.35, demand: 0.3, timeliness: 0.15, coverage: 0.2 })}\n</weights>`,
    `<candidate_topics>\n${candidates.map((t, i) => `T-${i + 1} [${t.sourceCategory}, ${t.mixCategory ?? "?"}, score ${Math.round(t.score ?? 0)}] ${t.title}`).join("\n") || "(none)"}\n</candidate_topics>`,
  ].join("\n\n");

  const out = await runAgent(ctx, "monitor", trigger, `${week.length} posts this week`, async (model) => {
    const r = await ctx.model.parse({ model, system: REPORT_SYSTEM, user, schema: ReportOutput, effort: "medium" });
    return { result: r.output, outputIds: [], usedModel: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  });
  const { weightSuggestion, ...narrative } = out;
  let suggestion: Suggestion | null = null;
  if (weightSuggestion) {
    const sum = weightSuggestion.relevance + weightSuggestion.demand + weightSuggestion.timeliness + weightSuggestion.coverage;
    if (sum > 0) {
      const n = (x: number) => Math.round((x / sum) * 100) / 100;
      suggestion = { relevance: n(weightSuggestion.relevance), demand: n(weightSuggestion.demand), timeliness: n(weightSuggestion.timeliness), coverage: n(weightSuggestion.coverage), reason: weightSuggestion.reason, status: "pending" };
    }
  }
  narrative.nextTopics = narrative.nextTopics.map((t) => ({ ...t, topic: t.topic && refs.has(t.topic) ? refs.get(t.topic)! : null }));
  const report: WeeklyReport = { period: { start, end: now }, stats, best, worst, bySource, byType, byChannel, narrative, suggestion, weightsBefore: project.scoreWeights ?? null };
  const [row] = await db
    .insert(monitorResults)
    .values({ projectId: ctx.projectId, kind: "weekly_report", subject: new Date(start).toISOString().slice(0, 10), summary: narrative.summary.slice(0, 1000), result: report, createdAt: now })
    .returning();
  await db.update(projects).set({ lastReportAt: now }).where(eq(projects.id, ctx.projectId));
  return row!;
}

export async function listReports(db: Db, projectId: string) {
  return db
    .select()
    .from(monitorResults)
    .where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.kind, "weekly_report")))
    .orderBy(desc(monitorResults.createdAt))
    .limit(52);
}

/** E-6: an approver accepts or dismisses the report's weight suggestion. */
export async function decideSuggestion(db: Db, projectId: string, actor: string, reportId: string, accept: boolean) {
  const [row] = await db.select().from(monitorResults).where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.id, reportId), eq(monitorResults.kind, "weekly_report")));
  if (!row) throw notFound("report not found");
  const report = row.result as WeeklyReport;
  if (!report.suggestion || report.suggestion.status !== "pending") throw conflict("no pending suggestion");
  const project = await getProject(db, projectId);
  const { relevance, demand, timeliness, coverage } = report.suggestion;
  const next = { relevance, demand, timeliness, coverage };
  report.suggestion = { ...report.suggestion, status: accept ? "applied" : "dismissed", decidedBy: actor };
  await db.update(monitorResults).set({ result: report }).where(eq(monitorResults.id, row.id));
  await writeApproval(db, { projectId, targetType: "report", targetId: row.id, actor, action: accept ? "approve" : "reject", diff: accept ? { scoreWeights: { before: project.scoreWeights, after: next } } : null });
  if (accept) {
    await db.update(projects).set({ scoreWeights: next, updatedAt: Date.now() }).where(eq(projects.id, projectId));
    await rescoreTopics(db, projectId);
  }
  await writeLog(db, { projectId, type: "admin_action", actor, action: accept ? "weights.applied_from_report" : "weights.suggestion_dismissed", outputIds: [row.id] });
  return report;
}

/** Monday from 09:00 in the project's time zone, once a week. */
export function weeklyWindow(now: number, timeZone: string, last: number | null) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
  const weekday = parts.find((p) => p.type === "weekday")?.value;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return weekday === "Mon" && hour >= 9 && (!last || now - last > 6 * DAY);
}

export type WeeklyDeps = { fetch?: typeof fetch; ask?: Ask };

/** The weekly monitor run for one project: search numbers, citation test, report. Each step is independent. */
export async function runWeekly(ctx: AgentContext, env: Env, deps: WeeklyDeps, trigger: string, now = Date.now()) {
  const project = await getProject(ctx.db, ctx.projectId);
  const f = deps.fetch ?? ((i, init) => fetch(i, init));
  const steps: Record<string, string> = {};
  try {
    const s = await searchStats(ctx.db, env, project, f, now);
    steps.search = s ? "ok" : "not connected";
  } catch (e) {
    steps.search = `failed: ${(e as Error).message}`;
  }
  if (deps.ask) {
    try {
      const c = await runCitationTest(ctx, deps.ask, `${trigger}: citations`, now);
      await ctx.db.update(projects).set({ lastCitedAt: now }).where(eq(projects.id, ctx.projectId));
      steps.citations = `${c.mentioned}/${c.asked} mentioned`;
    } catch (e) {
      steps.citations = `failed: ${(e as Error).message}`;
    }
  } else steps.citations = "no DeepSeek key";
  const report = await generateReport(ctx, `${trigger}: report`, now);
  await writeLog(ctx.db, { projectId: ctx.projectId, type: "agent_run", actor: "agent:monitor", action: "weekly", inputSummary: Object.entries(steps).map(([k, v]) => `${k}: ${v}`).join("; ").slice(0, 500), outputIds: [report.id] });
  return report;
}

export async function weeklyDue(db: Db, env: Env, ctxFor: (projectId: string) => AgentContext | null, deps: WeeklyDeps, now = Date.now()) {
  const rows = await db.select().from(projects).where(inArray(projects.status, ["running", "trial"]));
  for (const p of rows) {
    if (!weeklyWindow(now, p.timezone, p.lastReportAt)) continue;
    const ctx = ctxFor(p.id);
    if (!ctx) continue;
    // Claim the week first so an overlapping cron tick does not run it twice.
    await db.update(projects).set({ lastReportAt: now }).where(eq(projects.id, p.id));
    try {
      await runWeekly(ctx, env, deps, "weekly", now);
    } catch (e) {
      await writeLog(db, { projectId: p.id, type: "agent_run", actor: "agent:monitor", action: "weekly failed", inputSummary: (e as Error).message.slice(0, 300) });
    }
  }
}
