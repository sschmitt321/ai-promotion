/**
 * P-3: start a project from a template or from another project's setup. What is copied:
 * channel and source setup (without credentials or secrets), content mix, off-limits rules
 * and metric cards. Facts, credentials, members and history are never copied.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { connections, listItems, projects } from "../db/schema";
import { badRequest } from "../lib/errors";
import { writeLog } from "./audit";
import { addListItem, DEFAULT_FINANCE_BANNED } from "./facts";
import { getProject } from "./projects";

type Mix = { product: number; tutorial: number; proof: number; trend: number };
type MetricDef = { key: "tvl" | "github_stars" | "manual"; label?: string; value?: number | null };
export type Template = {
  id: string;
  label: string;
  description: string;
  /** Connections created without credentials; the wizard asks for those. */
  connections: { adapter: string; params?: Record<string, string> }[];
  contentMix: Mix;
  bannedPhrases: string[];
  bannedTopics: string[];
  metrics: MetricDef[];
};

export const TEMPLATES: Template[] = [
  {
    id: "crypto",
    label: "Crypto or DeFi product",
    description: "X, Reddit and HN; GitHub, DefiLlama and Hacker News sources; financial-promise phrases and price talk off-limits.",
    connections: [{ adapter: "x" }, { adapter: "github" }, { adapter: "defillama", params: { metric: "tvl" } }, { adapter: "hn" }],
    contentMix: { product: 0.4, tutorial: 0.3, proof: 0.2, trend: 0.1 },
    bannedPhrases: DEFAULT_FINANCE_BANNED,
    bannedTopics: ["price prediction", "token price", "airdrop", "investment advice"],
    metrics: [{ key: "tvl" }],
  },
  {
    id: "devtool",
    label: "Open-source developer tool",
    description: "X, HN and Reddit; GitHub, Hacker News and Search Console sources; more tutorials, GitHub stars card.",
    connections: [{ adapter: "x" }, { adapter: "github" }, { adapter: "hn" }, { adapter: "gsc" }],
    contentMix: { product: 0.3, tutorial: 0.4, proof: 0.2, trend: 0.1 },
    bannedPhrases: [],
    bannedTopics: [],
    metrics: [{ key: "github_stars" }],
  },
];

/** Params that hold secrets stay behind when a setup is copied. */
const SECRET_PARAM = /secret|token|key|password/i;
/** Params that name the other project's own property: a copy must never publish there. */
const OWN_PARAM: Record<string, string[]> = { website: ["repo", "urlPattern"] };

export async function templateFromProject(db: Db, sourceId: string): Promise<Template> {
  const src = await getProject(db, sourceId);
  const conns = await db.select().from(connections).where(eq(connections.projectId, sourceId));
  const rules = await db
    .select()
    .from(listItems)
    .where(and(eq(listItems.projectId, sourceId), inArray(listItems.type, ["banned_phrase", "banned_topic"]), eq(listItems.enabled, true)));
  return {
    id: `project:${src.id}`,
    label: src.name,
    description: "",
    connections: conns.map((c) => ({
      adapter: c.adapter,
      params: Object.fromEntries(Object.entries(c.params ?? {}).filter(([k]) => !SECRET_PARAM.test(k) && !(OWN_PARAM[c.adapter] ?? []).includes(k)).map(([k, v]) => [k, String(v ?? "")])),
    })),
    contentMix: { product: 0.4, tutorial: 0.3, proof: 0.2, trend: 0.1, ...((src.contentMix ?? {}) as Partial<Mix>) },
    bannedPhrases: rules.filter((r) => r.type === "banned_phrase").map((r) => r.content),
    bannedTopics: rules.filter((r) => r.type === "banned_topic").map((r) => r.content),
    metrics: ((src.metrics ?? []) as MetricDef[]).map((m) => (m.key === "manual" ? { key: m.key, label: m.label } : m)),
  };
}

export async function applyTemplate(db: Db, projectId: string, actor: string, t: Template) {
  if (!t.id.startsWith("project:") && !TEMPLATES.some((x) => x.id === t.id)) throw badRequest("unknown template");
  await db.update(projects).set({ contentMix: t.contentMix, metrics: t.metrics, updatedAt: Date.now() }).where(eq(projects.id, projectId));
  for (const c of t.connections) {
    // Without credentials, channels show as "not connected" and sources that need them do not run.
    await db.insert(connections).values({ projectId, adapter: c.adapter, params: c.params ?? {}, enabled: true });
  }
  for (const p of t.bannedPhrases) await addListItem(db, projectId, actor, "banned_phrase", p);
  for (const p of t.bannedTopics) await addListItem(db, projectId, actor, "banned_topic", p);
  await writeLog(db, { projectId, type: "admin_action", actor, action: "project.setup_copied", inputSummary: `from ${t.id}: ${t.connections.length} connections, ${t.bannedPhrases.length + t.bannedTopics.length} rules, ${t.metrics.length} cards` });
}
