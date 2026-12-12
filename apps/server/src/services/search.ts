/**
 * H-7: weekly search numbers from Google Search Console. Search Console has no API for the
 * index count, so "pages in search" is the number of pages with at least one impression.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { connections, monitorResults } from "../db/schema";
import type { Env } from "../env";
import { decryptJson } from "../lib/crypto";
import { googleAccessToken } from "../sources/gsc";
import { getJson } from "../sources/types";

const DAY = 24 * 3600_000;
type Row = { keys: string[]; clicks: number; impressions: number };

/** Words that make a query a brand query: the project name and the domain's first label. */
export function brandTerms(name: string, domain: string | null) {
  const terms = new Set<string>();
  const n = name.toLowerCase().trim();
  if (n) terms.add(n.replace(/\s+/g, ""));
  for (const w of n.split(/\s+/)) if (w.length >= 4) terms.add(w);
  const label = domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").split(".")[0];
  if (label && label.length >= 3) terms.add(label.toLowerCase());
  return [...terms];
}

export async function searchStats(db: Db, env: Env, project: { id: string; name: string; domain: string | null }, f: typeof fetch, now = Date.now()) {
  const [conn] = await db.select().from(connections).where(and(eq(connections.projectId, project.id), eq(connections.adapter, "gsc"), eq(connections.enabled, true)));
  if (!conn?.encryptedCredentials || !env.MASTER_KEY) return null;
  const creds = await decryptJson<{ serviceAccountJson: string }>(env.MASTER_KEY, conn.encryptedCredentials);
  const sa = JSON.parse(creds.serviceAccountJson) as { client_email: string; private_key: string };
  const token = await googleAccessToken(f, sa, "https://www.googleapis.com/auth/webmasters.readonly", now);
  const site = encodeURIComponent(String(conn.params?.siteUrl ?? "").trim());
  const end = new Date(now - 3 * DAY).toISOString().slice(0, 10);
  const start = new Date(now - 9 * DAY).toISOString().slice(0, 10);
  const query = (dimensions: string[]) =>
    getJson<{ rows?: Row[] }>(f, `https://www.googleapis.com/webmasters/v3/sites/${site}/searchAnalytics/query`, { authorization: `Bearer ${token}`, "content-type": "application/json" }, {
      method: "POST",
      body: JSON.stringify({ startDate: start, endDate: end, dimensions, rowLimit: 5000 }),
    });
  const [byQuery, byPage] = await Promise.all([query(["query"]), query(["page"])]);
  const brand = brandTerms(project.name, project.domain);
  const isBrand = (q: string) => brand.some((t) => q.toLowerCase().replace(/\s+/g, "").includes(t));
  let brandImpr = 0;
  let nonBrandImpr = 0;
  let nonBrandClicks = 0;
  for (const r of byQuery.rows ?? []) {
    if (isBrand(r.keys[0]!)) brandImpr += r.impressions;
    else {
      nonBrandImpr += r.impressions;
      nonBrandClicks += r.clicks;
    }
  }
  const result = { start, end, pagesWithImpressions: (byPage.rows ?? []).filter((r) => r.impressions > 0).length, nonBrandImpressions: nonBrandImpr, nonBrandClicks, brandImpressions: brandImpr, brandTerms: brand };
  await db.insert(monitorResults).values({
    projectId: project.id,
    kind: "search_stats",
    subject: end,
    summary: `${result.pagesWithImpressions} pages in search, ${nonBrandImpr} non-brand impressions`,
    result,
    createdAt: now,
  });
  return result;
}
