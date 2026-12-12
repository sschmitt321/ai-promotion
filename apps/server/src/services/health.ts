/**
 * Site health (PRD §7.1): daily checks that content can be read by search engines and AI,
 * foundation tasks that close themselves when a check passes (H-3), and third-party page
 * watching (H-6). Plain HTTP, no model: results go to monitor_results.
 */
import { and, desc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import type { Db } from "../db/client";
import { CHECK_STATUS, monitorResults, projects, tasks } from "../db/schema";
import { writeLog } from "./audit";

export type CheckStatus = (typeof CHECK_STATUS)[number];
export type CheckOutcome = { key: string; status: CheckStatus; summary: string; details?: Record<string, unknown> };

export const CHECK_KEYS = ["crawl", "robots", "sitemap", "llms_txt", "structured_data", "canonical"] as const;
export const CHECK_LABELS: Record<string, string> = {
  crawl: "Readable without JavaScript",
  robots: "robots.txt allows search and AI crawlers",
  sitemap: "Sitemap",
  llms_txt: "llms.txt",
  structured_data: "Structured data",
  canonical: "Canonical tag",
};
const DAY = 24 * 3600_000;
const UA = "Mozilla/5.0 (compatible; ai-promotion-check/1.0)";
/** Crawlers that matter for search and AI answers. Google-Extended only affects training, so it is not checked. */
const BOTS = ["Googlebot", "Bingbot", "OAI-SearchBot", "GPTBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "PerplexityBot"];

type Page = { status: number; text: string; contentType: string; error?: string };

/** GET with two retries on network errors and 5xx (§8). Never throws. */
export async function fetchPage(f: typeof fetch, url: string): Promise<Page> {
  let last: Page = { status: 0, text: "", contentType: "", error: "not fetched" };
  for (let i = 0; i < 3; i++) {
    try {
      const res = await f(url, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain,*/*" }, redirect: "follow" });
      const text = (await res.text()).slice(0, 2_000_000);
      last = { status: res.status, text, contentType: res.headers.get("content-type") ?? "" };
      if (res.status < 500) return last;
    } catch (e) {
      last = { status: 0, text: "", contentType: "", error: (e as Error).message };
    }
  }
  return last;
}

export function visibleText(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Returns the bots that robots.txt shuts out of the whole site. */
export function blockedBots(robots: string, bots = BOTS) {
  type Group = { agents: string[]; disallowAll: boolean; allowAll: boolean };
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === "user-agent") {
      if (!cur || !lastWasAgent) groups.push((cur = { agents: [], disallowAll: false, allowAll: false }));
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === "disallow" && value === "/") cur.disallowAll = true;
    if (field === "allow" && value === "/") cur.allowAll = true;
  }
  return bots.filter((bot) => {
    const g = groups.find((x) => x.agents.includes(bot.toLowerCase())) ?? groups.find((x) => x.agents.includes("*"));
    return !!g && g.disallowAll && !g.allowAll;
  });
}

const locs = (xml: string) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, "&"));
const sameSite = (a: string, b: string) => a.replace(/^www\./, "") === b.replace(/^www\./, "");

export async function runSiteChecks(f: typeof fetch, domain: string): Promise<CheckOutcome[]> {
  const host = domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const origin = `https://${host}`;
  const out: CheckOutcome[] = [];
  const [home, robotsPage, llms] = await Promise.all([fetchPage(f, `${origin}/`), fetchPage(f, `${origin}/robots.txt`), fetchPage(f, `${origin}/llms.txt`)]);

  // robots.txt
  const robots = robotsPage.status === 200 ? robotsPage.text : "";
  if (robotsPage.status === 200) {
    const blocked = blockedBots(robots);
    out.push(
      blocked.length
        ? { key: "robots", status: blocked.some((b) => ["Googlebot", "Bingbot"].includes(b)) ? "fail" : "warn", summary: `Blocks ${blocked.join(", ")}`, details: { blocked } }
        : { key: "robots", status: "pass", summary: "No search or AI crawler is blocked", details: { blocked } },
    );
  } else if (robotsPage.status === 404) out.push({ key: "robots", status: "pass", summary: "No robots.txt, so nothing is blocked" });
  else out.push({ key: "robots", status: "fail", summary: `robots.txt returned ${robotsPage.status || robotsPage.error}` });

  // sitemap
  const declared = [...robots.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]!);
  const sitemapUrl = declared[0] ?? `${origin}/sitemap.xml`;
  const sm = await fetchPage(f, sitemapUrl);
  let urls: string[] = [];
  if (sm.status === 200 && /<(urlset|sitemapindex)/i.test(sm.text)) {
    if (/<sitemapindex/i.test(sm.text)) {
      const children = locs(sm.text);
      for (const c of children.slice(0, 3)) urls.push(...locs((await fetchPage(f, c)).text));
      out.push({ key: "sitemap", status: urls.length ? "pass" : "fail", summary: `Index with ${children.length} sitemaps, ${urls.length} URLs in the first ${Math.min(3, children.length)}`, details: { url: sitemapUrl, sitemaps: children.length, urls: urls.length } });
    } else {
      urls = locs(sm.text);
      out.push({ key: "sitemap", status: urls.length ? "pass" : "fail", summary: `${urls.length} URLs`, details: { url: sitemapUrl, urls: urls.length } });
    }
  } else out.push({ key: "sitemap", status: "fail", summary: `${sitemapUrl} ${sm.status === 200 ? "is not a sitemap" : `returned ${sm.status || sm.error}`}`, details: { url: sitemapUrl } });

  // crawl: the home page and a few sitemap pages must have their text in the HTML.
  const sample = [`${origin}/`, ...urls.filter((u) => u.replace(/\/$/, "") !== origin).slice(0, 3)];
  const pages = await Promise.all(sample.map(async (u, i) => ({ url: u, page: i === 0 ? home : await fetchPage(f, u) })));
  const read = pages.map(({ url, page }) => ({ url, status: page.status, chars: page.status === 200 ? visibleText(page.text).length : 0 }));
  const thin = read.filter((r) => r.status !== 200 || r.chars < 200);
  out.push(
    home.status !== 200
      ? { key: "crawl", status: "fail", summary: `Home page returned ${home.status || home.error}`, details: { pages: read } }
      : thin.length
        ? { key: "crawl", status: thin.length === read.length ? "fail" : "warn", summary: `${thin.length} of ${read.length} pages have little or no text without JavaScript`, details: { pages: read } }
        : { key: "crawl", status: "pass", summary: `${read.length} pages readable, ${Math.min(...read.map((r) => r.chars))}+ characters each`, details: { pages: read } },
  );

  // llms.txt
  const llmsOk = llms.status === 200 && !/^\s*<(!doctype|html)/i.test(llms.text) && llms.text.trim().length > 20;
  out.push(llmsOk ? { key: "llms_txt", status: "pass", summary: `${llms.text.trim().split(/\n/).length} lines` } : { key: "llms_txt", status: "fail", summary: llms.status === 200 ? "llms.txt is an HTML page, not text" : `llms.txt returned ${llms.status || llms.error}` });

  // structured data (JSON-LD on the home page)
  const blocks = [...home.text.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!);
  const types: string[] = [];
  let broken = 0;
  for (const b of blocks) {
    try {
      const j = JSON.parse(b) as unknown;
      const items = (Array.isArray(j) ? j : (j as { "@graph"?: unknown[] })["@graph"] ?? [j]) as { "@type"?: string | string[] }[];
      for (const it of items) if (it?.["@type"]) types.push(...([] as string[]).concat(it["@type"]));
    } catch {
      broken++;
    }
  }
  out.push(
    !blocks.length
      ? { key: "structured_data", status: "fail", summary: "No JSON-LD on the home page" }
      : broken
        ? { key: "structured_data", status: "warn", summary: `${broken} of ${blocks.length} JSON-LD blocks do not parse`, details: { types } }
        : { key: "structured_data", status: "pass", summary: types.length ? types.join(", ") : `${blocks.length} JSON-LD blocks`, details: { types } },
  );

  // canonical
  const tag = home.text.match(/<link[^>]+rel=["']canonical["'][^>]*>/i)?.[0];
  const href = tag?.match(/href=["']([^"']+)["']/i)?.[1];
  let canonicalHost: string | null = null;
  try {
    canonicalHost = href ? new URL(href, origin).host : null;
  } catch {
    canonicalHost = null;
  }
  out.push(
    !href
      ? { key: "canonical", status: "fail", summary: "No canonical tag on the home page" }
      : canonicalHost && sameSite(canonicalHost, host)
        ? { key: "canonical", status: "pass", summary: href }
        : { key: "canonical", status: "warn", summary: `Points to another site: ${href}` },
  );
  return out;
}

async function latestBySubject(db: Db, projectId: string, kind: "site_check" | "third_party") {
  const rows = await db
    .select()
    .from(monitorResults)
    .where(and(eq(monitorResults.projectId, projectId), eq(monitorResults.kind, kind)))
    .orderBy(desc(monitorResults.createdAt))
    .limit(400);
  const m = new Map<string, typeof monitorResults.$inferSelect>();
  for (const r of rows) if (!m.has(r.subject)) m.set(r.subject, r);
  return m;
}

/** Stores the results, opens and closes foundation tasks (H-3) and alerts on pass → fail (H-2). */
export async function recordChecks(db: Db, projectId: string, outcomes: CheckOutcome[], now = Date.now()) {
  const prev = await latestBySubject(db, projectId, "site_check");
  const open = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), eq(tasks.type, "foundation_fix"), inArray(tasks.status, ["open", "in_progress"])));
  for (const o of outcomes) {
    await db.insert(monitorResults).values({ projectId, kind: "site_check", subject: o.key, status: o.status, summary: o.summary.slice(0, 500), result: o.details ?? null, createdAt: now });
    const related = `check:${o.key}`;
    const mine = open.filter((t) => t.relatedId === related);
    if (o.status === "pass") {
      if (mine.length) {
        await db.update(tasks).set({ status: "done", updatedAt: now }).where(inArray(tasks.id, mine.map((t) => t.id)));
        await writeLog(db, { projectId, type: "agent_run", actor: "agent:monitor", action: "foundation.closed", inputSummary: `${CHECK_LABELS[o.key]} passes again`, outputIds: mine.map((t) => t.id) });
      }
      continue;
    }
    if (o.status === "fail" && !mine.length) {
      await db.insert(tasks).values({ projectId, type: "foundation_fix", title: `${CHECK_LABELS[o.key]}: ${o.summary}`.slice(0, 300), relatedId: related, createdAt: now, updatedAt: now });
    }
    if (o.status === "fail" && prev.get(o.key)?.status === "pass") {
      await db.insert(tasks).values({ projectId, type: "check_failed", title: `${CHECK_LABELS[o.key]} stopped passing: ${o.summary}`.slice(0, 300), relatedId: related, createdAt: now, updatedAt: now });
    }
  }
}

async function digest(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

/** H-6: a third-party page changed (text, expected mention, or HTTP status). Digits are ignored so live numbers don't count. */
export async function watchPages(db: Db, f: typeof fetch, projectId: string, pages: { label: string; url: string; expect?: string | null }[], now = Date.now()) {
  const prev = await latestBySubject(db, projectId, "third_party");
  for (const p of pages) {
    const page = await fetchPage(f, p.url);
    const text = visibleText(page.text);
    const hash = await digest(text.replace(/[\d.,$%]+/g, "#").toLowerCase());
    const found = p.expect ? text.toLowerCase().includes(p.expect.toLowerCase()) : null;
    const status: CheckStatus = page.status !== 200 ? "fail" : found === false ? "warn" : "pass";
    const summary = page.status !== 200 ? `Returned ${page.status || page.error}` : found === false ? `"${p.expect}" is no longer on the page` : found ? `Mentions "${p.expect}"` : "Reachable";
    const before = prev.get(p.url);
    const old = before?.result as { hash?: string; found?: boolean | null; httpStatus?: number } | undefined;
    await db.insert(monitorResults).values({ projectId, kind: "third_party", subject: p.url, status, summary: `${p.label}: ${summary}`.slice(0, 500), result: { label: p.label, hash, found, httpStatus: page.status }, createdAt: now });
    if (!old) continue;
    const changes = [old.httpStatus !== page.status && `status ${old.httpStatus} → ${page.status}`, old.found !== found && summary, old.hash !== hash && page.status === 200 && old.httpStatus === 200 && "content changed"].filter(Boolean);
    if (changes.length) await db.insert(tasks).values({ projectId, type: "page_changed", title: `${p.label} changed: ${changes.join("; ")}`.slice(0, 300), relatedId: p.url, createdAt: now, updatedAt: now });
  }
}

/** Daily: site checks and watched pages for every running or trial project with a domain. */
export async function checkDue(db: Db, f: typeof fetch = (i, init) => fetch(i, init), now = Date.now()) {
  const due = await db
    .select()
    .from(projects)
    .where(and(inArray(projects.status, ["running", "trial"]), or(isNull(projects.lastCheckedAt), lte(projects.lastCheckedAt, now - DAY))));
  for (const p of due) {
    // Claim the day first so an overlapping cron tick does not run it twice.
    await db.update(projects).set({ lastCheckedAt: now }).where(eq(projects.id, p.id));
    const started = Date.now();
    try {
      const outcomes = p.domain ? await runSiteChecks(f, p.domain) : [];
      await recordChecks(db, p.id, outcomes, now);
      if (p.watchPages?.length) await watchPages(db, f, p.id, p.watchPages, now);
      await writeLog(db, { projectId: p.id, type: "agent_run", actor: "agent:monitor", action: "site.check", inputSummary: outcomes.map((o) => `${o.key}:${o.status}`).join(" ") || "no domain", durationMs: Date.now() - started });
    } catch (e) {
      await writeLog(db, { projectId: p.id, type: "agent_run", actor: "agent:monitor", action: "site.check failed", inputSummary: (e as Error).message.slice(0, 300), durationMs: Date.now() - started });
    }
  }
}

/** Latest result per check and watched page, plus foundation tasks (H-2, H-3, H-6). */
export async function healthSummary(db: Db, projectId: string) {
  const checks = await latestBySubject(db, projectId, "site_check");
  const pages = await latestBySubject(db, projectId, "third_party");
  const foundation = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), eq(tasks.type, "foundation_fix")))
    .orderBy(desc(tasks.createdAt))
    .limit(100);
  return {
    checks: CHECK_KEYS.map((k) => ({ key: k, label: CHECK_LABELS[k], latest: checks.get(k) ?? null })),
    pages: [...pages.values()],
    foundation,
  };
}
