/**
 * Results page (PRD §7.2): metric cards (E-1), the content table (E-2), trace from a post
 * back to its facts (E-3), and totals by topic source, content type and channel (E-4).
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import type { PostMetrics } from "../adapters/types";
import type { Db } from "../db/client";
import { connections, draftCitations, drafts, facts, monitorResults, publications, topics } from "../db/schema";
import { notFound } from "../lib/errors";
import { llamaLabel } from "../sources/defillama";
import { topicEvidence } from "./planner";
import { getProject } from "./projects";

const DAY = 24 * 3600_000;

export type ContentRow = {
  publicationId: string;
  channel: string;
  sentAt: number | null;
  url: string | null;
  status: string;
  title: string;
  draftType: string;
  topicId: string | null;
  topicTitle: string | null;
  sourceCategory: string | null;
  mixCategory: string | null;
  impressions: number | null;
  clicks: number | null;
  engagements: number | null;
  measuredAt: number | null;
};

async function latestMetrics(db: Db, projectId: string, pubIds: string[]) {
  const out = new Map<string, { m: PostMetrics; at: number }>();
  for (let i = 0; i < pubIds.length; i += 90) {
    const rows = await db
      .select({ pid: monitorResults.publicationId, result: monitorResults.result, at: monitorResults.createdAt })
      .from(monitorResults)
      .where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.kind, "channel_metrics"), inArray(monitorResults.publicationId, pubIds.slice(i, i + 90))))
      .orderBy(desc(monitorResults.createdAt));
    for (const r of rows) if (r.result && !out.has(r.pid!)) out.set(r.pid!, { m: r.result as PostMetrics, at: r.at });
  }
  return out;
}

export async function contentTable(db: Db, projectId: string, since = 0, until = Number.MAX_SAFE_INTEGER): Promise<ContentRow[]> {
  const rows = await db
    .select({ pub: publications, draft: drafts, topic: topics })
    .from(publications)
    .innerJoin(drafts, eq(drafts.id, publications.draftId))
    .leftJoin(topics, eq(topics.id, drafts.topicId))
    .where(and(eq(publications.projectId, projectId), inArray(publications.status, ["sent", "collecting", "ended", "withdrawn"]), gte(publications.sentAt, since)))
    .orderBy(desc(publications.sentAt));
  const inRange = rows.filter((r) => (r.pub.sentAt ?? 0) < until);
  const metrics = await latestMetrics(db, projectId, inRange.map((r) => r.pub.id));
  return inRange.map(({ pub, draft, topic }) => {
    const m = metrics.get(pub.id);
    const text = draft.title ?? pub.body.slice(0, 120);
    return {
      publicationId: pub.id,
      channel: pub.channel,
      sentAt: pub.sentAt,
      url: pub.externalUrl,
      status: pub.status,
      title: text,
      draftType: draft.type,
      topicId: topic?.id ?? null,
      topicTitle: topic?.title ?? null,
      sourceCategory: topic?.sourceCategory ?? null,
      mixCategory: topic?.mixCategory ?? null,
      impressions: m?.m.impressions ?? null,
      clicks: m?.m.clicks ?? null,
      engagements: m?.m.engagements ?? null,
      measuredAt: m?.at ?? null,
    };
  });
}

export type Breakdown = { key: string; posts: number; impressions: number; clicks: number; engagements: number; measured: number };

/** E-4: totals by one dimension. Posts without numbers count as posts but add nothing. */
export function breakdown(rows: ContentRow[], dim: "sourceCategory" | "draftType" | "channel"): Breakdown[] {
  const m = new Map<string, Breakdown>();
  for (const r of rows) {
    const key = r[dim] ?? "manual";
    const b = m.get(key) ?? { key, posts: 0, impressions: 0, clicks: 0, engagements: 0, measured: 0 };
    b.posts++;
    if (r.engagements !== null) b.measured++;
    b.impressions += r.impressions ?? 0;
    b.clicks += r.clicks ?? 0;
    b.engagements += r.engagements ?? 0;
    m.set(key, b);
  }
  return [...m.values()].sort((a, b) => b.engagements - a.engagements);
}

/** E-3: a post back to its draft, topic, signals and cited facts. */
export async function tracePublication(db: Db, projectId: string, publicationId: string) {
  const [pub] = await db.select().from(publications).where(and(eq(publications.projectId, projectId), eq(publications.id, publicationId)));
  if (!pub) throw notFound("publication not found");
  const [draft] = await db.select().from(drafts).where(eq(drafts.id, pub.draftId));
  const [topic] = draft?.topicId ? await db.select().from(topics).where(eq(topics.id, draft.topicId)) : [];
  const evidence = topic ? await topicEvidence(db, projectId, [topic.id]) : [];
  const cites = draft ? await db.select().from(draftCitations).where(eq(draftCitations.draftId, draft.id)) : [];
  const factRows = cites.length ? await db.select().from(facts).where(inArray(facts.id, [...new Set(cites.map((c) => c.factId))])) : [];
  const history = await db
    .select({ at: monitorResults.createdAt, result: monitorResults.result })
    .from(monitorResults)
    .where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.kind, "channel_metrics"), eq(monitorResults.publicationId, pub.id)))
    .orderBy(monitorResults.createdAt);
  return {
    publication: pub,
    metrics: history.filter((h) => h.result).map((h) => ({ at: h.at, ...(h.result as PostMetrics) })),
    draft: draft ? { id: draft.id, type: draft.type, channel: draft.channel, title: draft.title, sentences: draft.sentences, version: draft.version } : null,
    topic: topic ?? null,
    signals: evidence,
    facts: factRows.map((f) => ({ id: f.id, seq: f.seq, statement: f.statement, status: f.status, sourceUrl: f.sourceUrl, sentences: cites.filter((c) => c.factId === f.id).map((c) => c.sentenceIndex) })),
  };
}

/** E-1 business metrics a project can show. Values come from the sources it already runs. */
export const BUSINESS_METRICS = {
  tvl: { label: "TVL", source: "defillama" },
  github_stars: { label: "GitHub stars", source: "github" },
  manual: { label: "Custom", source: null },
} as const;
export type MetricDef = { key: keyof typeof BUSINESS_METRICS; label?: string; value?: number | null };
export type MetricCard = { key: string; label: string; value: number | null; previous: number | null; unit?: "usd" | "percent"; exact: boolean; note?: string };

export async function metricCards(db: Db, projectId: string, now = Date.now()): Promise<MetricCard[]> {
  const project = await getProject(db, projectId);
  const cards: MetricCard[] = [];
  const conns = await db.select().from(connections).where(eq(connections.projectId, projectId));
  for (const def of (project.metrics ?? []) as MetricDef[]) {
    const meta = BUSINESS_METRICS[def.key];
    if (!meta) continue;
    const conn = meta.source ? conns.find((c) => c.adapter === meta.source) : undefined;
    const cursor = (conn?.cursor ?? null) as Record<string, number> | null;
    if (def.key === "tvl") {
      // A project has one DefiLlama connection: the card shows whichever number it reads (TVL, or 24h volume or fees) and is named after it.
      const metric = String(conn?.cursor?.metric ?? (conn?.params?.metric || "tvl"));
      cards.push({ key: "tvl", label: def.label ?? llamaLabel(metric) ?? meta.label, value: cursor?.current ?? cursor?.value ?? null, previous: cursor?.weekAgo ?? null, unit: "usd", exact: true });
    } else if (def.key === "github_stars") cards.push({ key: "github_stars", label: def.label ?? meta.label, value: cursor?.stars ?? null, previous: cursor?.starsWeekAgo ?? null, exact: true });
    else cards.push({ key: "manual", label: def.label ?? meta.label, value: def.value ?? null, previous: null, exact: true });
  }
  const last30 = await contentTable(db, projectId, now - 30 * DAY);
  const prev30 = await contentTable(db, projectId, now - 60 * DAY, now - 30 * DAY);
  const sum = (rows: ContentRow[], k: "engagements" | "impressions") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  cards.push({ key: "published", label: "Published, 30 days", value: last30.length, previous: prev30.length, exact: true });
  cards.push({ key: "engagements", label: "Interactions, 30 days", value: sum(last30, "engagements"), previous: sum(prev30, "engagements"), exact: true });
  const [search, searchPrev] = await db
    .select()
    .from(monitorResults)
    .where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.kind, "search_stats")))
    .orderBy(desc(monitorResults.createdAt))
    .limit(2);
  const s = search?.result as { pagesWithImpressions?: number } | undefined;
  cards.push({ key: "indexed", label: "Pages in search", value: s?.pagesWithImpressions ?? null, previous: (searchPrev?.result as { pagesWithImpressions?: number } | undefined)?.pagesWithImpressions ?? null, exact: true, note: "Pages with at least one search impression in the week" });
  const rate = await citationRate(db, projectId);
  cards.push({ key: "ai_citation", label: "AI citation rate", value: rate.current, previous: rate.previous, unit: "percent", exact: true, note: "Share of AI answers to the question list that mention the project" });
  return cards;
}

/** Share of answers that mention the project, in the latest and the previous citation run. */
export async function citationRate(db: Db, projectId: string) {
  const rows = await db
    .select({ result: monitorResults.result, at: monitorResults.createdAt })
    .from(monitorResults)
    .where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.kind, "citation_test")))
    .orderBy(desc(monitorResults.createdAt))
    .limit(500);
  const runs = new Map<string, { n: number; hit: number }>();
  for (const r of rows) {
    const res = r.result as { runId?: string; mentioned?: boolean } | null;
    if (!res?.runId) continue;
    const x = runs.get(res.runId) ?? { n: 0, hit: 0 };
    x.n++;
    if (res.mentioned) x.hit++;
    runs.set(res.runId, x);
  }
  const [a, b] = [...runs.values()];
  return { current: a ? Math.round((a.hit / a.n) * 100) : null, previous: b ? Math.round((b.hit / b.n) * 100) : null };
}
