/**
 * Channel numbers after publishing (PRD §7.2, §8 监测 "发布后定时取数"). Samples each post at
 * 1 h, 1 day, 3 days, 7 days and 14 days, then marks it ended. X numbers come from
 * twitterapi.io; manual Reddit and HN posts read public numbers from the pasted link.
 */
import { and, eq, gte, inArray } from "drizzle-orm";
import { TWITTERAPI_USD_PER_ID, twitterapiMetrics } from "../adapters/twitterapi";
import type { PostMetrics } from "../adapters/types";
import type { Db } from "../db/client";
import { monitorResults, projects, publications, usage } from "../db/schema";
import type { Env } from "../env";
import { writeLog } from "./audit";

const HOUR = 3600_000;
export const SAMPLE_AT = [HOUR, 24 * HOUR, 72 * HOUR, 7 * 24 * HOUR, 14 * 24 * HOUR];

type Pub = typeof publications.$inferSelect;

/** Public numbers for a manually posted Reddit or HN link. */
export async function publicMetrics(f: typeof fetch, url: string): Promise<PostMetrics | null> {
  const hn = url.match(/news\.ycombinator\.com\/item\?id=(\d+)/);
  if (hn) {
    const res = await f(`https://hacker-news.firebaseio.com/v0/item/${hn[1]}.json`);
    if (!res.ok) throw new Error(`HN ${res.status}`);
    const j = (await res.json()) as { score?: number; descendants?: number } | null;
    if (!j) return null;
    return { impressions: null, clicks: null, engagements: (j.score ?? 0) + (j.descendants ?? 0), raw: { points: j.score ?? 0, comments: j.descendants ?? 0 } };
  }
  const rd = url.match(/reddit\.com\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)/i);
  if (rd) {
    const res = await f(`https://www.reddit.com/comments/${rd[1]}.json?limit=1`, { headers: { "user-agent": "ai-promotion-metrics/1.0" } });
    if (!res.ok) throw new Error(`Reddit ${res.status}`);
    const j = (await res.json()) as { data?: { children?: { data?: { score?: number; num_comments?: number; upvote_ratio?: number } }[] } }[];
    const d = j[0]?.data?.children?.[0]?.data;
    if (!d) return null;
    return { impressions: null, clicks: null, engagements: (d.score ?? 0) + (d.num_comments ?? 0), raw: { score: d.score ?? 0, comments: d.num_comments ?? 0 } };
  }
  return null;
}

const samplesTaken = async (db: Db, ids: string[]) => {
  if (!ids.length) return new Map<string, number>();
  const rows = await db
    .select({ pid: monitorResults.publicationId })
    .from(monitorResults)
    .where(and(eq(monitorResults.kind, "channel_metrics"), inArray(monitorResults.publicationId, ids)));
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.pid!, (m.get(r.pid!) ?? 0) + 1);
  return m;
};

export async function collectMetricsDue(db: Db, env: Env, deps: { fetch?: typeof fetch } = {}, now = Date.now()) {
  const f = deps.fetch ?? ((i, init) => fetch(i, init));
  const live = await db
    .select({ pub: publications })
    .from(publications)
    .innerJoin(projects, eq(projects.id, publications.projectId))
    .where(and(inArray(publications.status, ["sent", "collecting"]), gte(publications.sentAt, now - 15 * 24 * HOUR), inArray(projects.status, ["running", "trial", "paused"])));
  const taken = await samplesTaken(db, live.map((r) => r.pub.id));
  const due: Pub[] = [];
  for (const { pub } of live) {
    const n = taken.get(pub.id) ?? 0;
    if (n >= SAMPLE_AT.length) continue;
    if (now - (pub.sentAt ?? now) >= SAMPLE_AT[n]!) due.push(pub);
  }
  // Group auto posts by project and channel so one API call covers many posts.
  const groups = new Map<string, Pub[]>();
  for (const p of due) groups.set(`${p.projectId}|${p.channel}`, [...(groups.get(`${p.projectId}|${p.channel}`) ?? []), p]);
  let stored = 0;
  for (const [key, pubs] of groups) {
    const [projectId, channel] = key.split("|") as [string, string];
    let numbers: Record<string, PostMetrics | null> = {};
    try {
      if (channel === "x") {
        const ids = pubs.map((p) => p.externalId).filter((x): x is string => !!x && !x.startsWith("dry-"));
        const byExt = ids.length && env.TWITTERAPI_IO_KEY ? await twitterapiMetrics(env.TWITTERAPI_IO_KEY, ids, f) : {};
        numbers = Object.fromEntries(pubs.map((p) => [p.id, p.externalId ? (byExt[p.externalId] ?? null) : null]));
        if (ids.length && env.TWITTERAPI_IO_KEY) await db.insert(usage).values({ projectId, category: "channel_api", quantity: ids.length, amountUsd: TWITTERAPI_USD_PER_ID * ids.length, note: "twitterapi.io" });
      } else {
        for (const p of pubs) numbers[p.id] = p.externalUrl ? await publicMetrics(f, p.externalUrl).catch(() => null) : null;
      }
    } catch (e) {
      await writeLog(db, { projectId, type: "agent_run", actor: "agent:monitor", action: `metrics.${channel} failed`, inputSummary: (e as Error).message.slice(0, 300), outputIds: pubs.map((p) => p.id) });
      continue;
    }
    for (const p of pubs) {
      const m = numbers[p.id];
      const n = (taken.get(p.id) ?? 0) + 1;
      // A post with nothing to read (a dry run, a deleted post) still advances its schedule.
      await db.insert(monitorResults).values({
        projectId,
        kind: "channel_metrics",
        subject: p.id,
        publicationId: p.id,
        summary: m ? `${m.impressions ?? "?"} impressions, ${m.engagements} interactions` : "no numbers",
        result: m ?? null,
        createdAt: now,
      });
      stored++;
      await db
        .update(publications)
        .set({ status: n >= SAMPLE_AT.length ? "ended" : "collecting", updatedAt: now })
        .where(eq(publications.id, p.id));
    }
  }
  return { stored };
}
