import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { deepseekWebAnswer, type WebAnswer } from "../src/agents/deepseek";
import type { ParseRequest } from "../src/agents/model";
import { JudgeOutput, ReportOutput } from "../src/agents/monitor";
import { drafts, publications, topics } from "../src/db/schema";
import { blockedBots, recordChecks, runSiteChecks } from "../src/services/health";
import { collectMetricsDue, SAMPLE_AT } from "../src/services/metrics";
import { weeklyWindow } from "../src/services/report";
import { brandTerms } from "../src/services/search";
import { ADMIN, makeTestApp, ScriptedModel } from "./helpers";

const ALICE = "alice@example.com";
const HOUR = 3600_000;

type Site = Record<string, string | { status: number; body?: string }>;
function siteFetch(site: Site) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const hit = site[url];
    if (hit === undefined) return new Response("not found", { status: 404 });
    if (typeof hit === "string") return new Response(hit, { status: 200 });
    return new Response(hit.body ?? "", { status: hit.status });
  }) as typeof fetch;
  return { impl, calls };
}

const longText = "StableFlow moves stablecoins between chains with clear fees. ".repeat(10);
const goodSite: Site = {
  "https://stableflow.ai/": `<html><head><link rel="canonical" href="https://stableflow.ai/"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"StableFlow"}</script></head><body><p>${longText}</p></body></html>`,
  "https://stableflow.ai/robots.txt": "User-agent: *\nAllow: /\nUser-agent: Google-Extended\nDisallow: /\nSitemap: https://stableflow.ai/sitemap.xml",
  "https://stableflow.ai/sitemap.xml": "<urlset><url><loc>https://stableflow.ai/</loc></url><url><loc>https://stableflow.ai/docs</loc></url></urlset>",
  "https://stableflow.ai/docs": `<html><body><main>${longText}</main></body></html>`,
  "https://stableflow.ai/llms.txt": "# StableFlow\n> Cross-chain stablecoin transfers.\n- [Docs](https://stableflow.ai/docs)",
};

type Handler = (req: ParseRequest<z.ZodType>) => unknown;
async function setup(opts: { handler?: Handler; ask?: (q: string) => Promise<WebAnswer>; fetch?: typeof fetch } = {}) {
  const model = new ScriptedModel(opts.handler ?? (() => ({})));
  const t = makeTestApp({ model, webAsk: opts.ask, fetch: opts.fetch });
  const p = (await t.call("POST", "/api/projects", ADMIN, { name: "StableFlow", domain: "stableflow.ai", contentLanguage: "en", timezone: "UTC" })).body;
  await t.call("POST", `/api/projects/${p.id}/members`, ADMIN, { email: ALICE });
  const f1 = (await t.call("POST", `/api/projects/${p.id}/facts`, ALICE, { statement: "StableFlow charges a 0.1% transfer fee", verify: true })).body;
  await t.call("POST", `/api/projects/${p.id}/status`, ADMIN, { status: "trial" });
  return { ...t, model, p, base: `/api/projects/${p.id}`, f1 };
}

/** A published post with a topic, for the results page and metrics. */
async function seedPost(t: Awaited<ReturnType<typeof setup>>, o: { channel: string; url?: string; externalId?: string; sentAt: number; source?: "internal" | "user_need"; title?: string; factId?: string }) {
  const [topic] = await t.db
    .insert(topics)
    .values({ projectId: t.p.id, title: o.title ?? "USDC on Base", sourceCategory: o.source ?? "internal", status: "done", createdBy: ALICE })
    .returning();
  const [draft] = await t.db
    .insert(drafts)
    .values({ projectId: t.p.id, topicId: topic!.id, channel: o.channel, type: "short_post", sentences: [{ text: "Fees are 0.1%.", factIds: o.factId ? [o.factId] : [], needsFact: true }], status: "published" })
    .returning();
  if (o.factId) t.raw.prepare("insert into draft_citations (project_id, draft_id, sentence_index, fact_id) values (?, ?, 0, ?)").run(t.p.id, draft!.id, o.factId);
  const [pub] = await t.db
    .insert(publications)
    .values({ projectId: t.p.id, draftId: draft!.id, channel: o.channel, body: "Fees are 0.1%.", status: "sent", sentAt: o.sentAt, externalUrl: o.url ?? null, externalId: o.externalId ?? null })
    .returning();
  return { topic: topic!, draft: draft!, pub: pub! };
}

describe("site health", () => {
  it("passes a well-built site", async () => {
    const out = await runSiteChecks(siteFetch(goodSite).impl, "stableflow.ai");
    expect(Object.fromEntries(out.map((o) => [o.key, o.status]))).toEqual({ robots: "pass", sitemap: "pass", crawl: "pass", llms_txt: "pass", structured_data: "pass", canonical: "pass" });
  });

  it("finds pages that need JavaScript, blocked crawlers and missing files", async () => {
    const out = await runSiteChecks(
      siteFetch({ "https://spa.example/": '<html><body><div id="root"></div><script src="/app.js"></script></body></html>', "https://spa.example/robots.txt": "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin" }).impl,
      "https://spa.example/",
    );
    const by = Object.fromEntries(out.map((o) => [o.key, o]));
    expect(by.crawl!.status).toBe("fail");
    expect(by.robots).toMatchObject({ status: "warn", summary: "Blocks GPTBot" });
    expect(by.sitemap!.status).toBe("fail");
    expect(by.llms_txt!.status).toBe("fail");
    expect(by.structured_data!.status).toBe("fail");
    expect(by.canonical!.status).toBe("fail");
    expect(blockedBots("User-agent: *\nDisallow: /")).toContain("Googlebot");
    expect(blockedBots("User-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nAllow: /")).toEqual(["Googlebot", "Bingbot"]);
  });

  it("opens a foundation task on failure, alerts when a passing check breaks, and closes the task when it passes again", async () => {
    const t = await setup();
    const tasksOf = (type: string) => t.raw.prepare("select * from tasks where type = ? order by created_at").all(type) as { status: string; related_id: string }[];
    await recordChecks(t.db, t.p.id, [{ key: "llms_txt", status: "fail", summary: "llms.txt returned 404" }], 1);
    expect(tasksOf("foundation_fix")).toHaveLength(1);
    expect(tasksOf("check_failed")).toHaveLength(0); // first run: nothing to compare with
    await recordChecks(t.db, t.p.id, [{ key: "llms_txt", status: "fail", summary: "llms.txt returned 404" }], 2);
    expect(tasksOf("foundation_fix")).toHaveLength(1); // no duplicate while open
    await recordChecks(t.db, t.p.id, [{ key: "llms_txt", status: "pass", summary: "3 lines" }], 3);
    expect(tasksOf("foundation_fix")[0]!.status).toBe("done");
    await recordChecks(t.db, t.p.id, [{ key: "llms_txt", status: "fail", summary: "llms.txt returned 500" }], 4);
    expect(tasksOf("check_failed")).toHaveLength(1);
    expect(tasksOf("foundation_fix").filter((x) => x.status === "open")).toHaveLength(1);
  });

  it("runs checks from the page, and watches third-party pages for changes", async () => {
    const site = { ...goodSite, "https://defillama.com/protocol/stableflow": "<p>StableFlow TVL $1.2M</p>" } as Site;
    const f = siteFetch(site);
    const t = await setup({ fetch: f.impl });
    await t.call("PATCH", t.base, ADMIN, { watchPages: [{ label: "DefiLlama", url: "https://defillama.com/protocol/stableflow", expect: "StableFlow" }] });
    let h = await t.call("POST", `${t.base}/health/check`, ALICE);
    expect(h.status).toBe(200);
    expect(h.body.checks.every((c: { latest: { status: string } }) => c.latest.status === "pass")).toBe(true);
    site["https://defillama.com/protocol/stableflow"] = "<p>StableFlow TVL $1.5M</p>"; // only numbers changed
    await t.call("POST", `${t.base}/health/check`, ALICE);
    expect(t.raw.prepare("select count(*) n from tasks where type = 'page_changed'").get()).toEqual({ n: 0 });
    site["https://defillama.com/protocol/stableflow"] = "<p>This protocol is flagged as risky</p>";
    h = await t.call("POST", `${t.base}/health/check`, ALICE);
    expect(h.body.pages[0]).toMatchObject({ status: "warn" });
    const changed = t.raw.prepare("select title from tasks where type = 'page_changed'").all() as { title: string }[];
    expect(changed).toHaveLength(1);
    expect(changed[0]!.title).toContain("no longer on the page");
  });
});

describe("AI citation test", () => {
  it("reads DeepSeek web search answers with cited and searched pages", async () => {
    let body: Record<string, unknown> = {};
    const f = (async (_u: string, init?: RequestInit) => {
      body = JSON.parse(String(init!.body));
      return new Response(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "StableFlow charges 0.5% per transfer.",
                annotations: [{ type: "url_citation", url: "https://review.example/stableflow", title: "Review", start_index: 0, end_index: 10 }],
                server_tool_calls: [{ calls: [{ sources: [{ title: "Docs", url: "https://stableflow.ai/docs" }, { title: "Review", url: "https://review.example/stableflow" }] }] }],
              },
            },
          ],
          usage: { prompt_tokens: 900, completion_tokens: 60 },
        }),
      );
    }) as unknown as typeof fetch;
    const a = await deepseekWebAnswer("k", "What does StableFlow cost?", f);
    expect(body).toMatchObject({ model: "deepseek-flash", tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }] });
    expect(body.response_format).toBeUndefined();
    expect(a.sources).toEqual([
      { title: "Review", url: "https://review.example/stableflow", cited: true },
      { title: "Docs", url: "https://stableflow.ai/docs", cited: false },
    ]);
    expect(a).toMatchObject({ inputTokens: 900, outputTokens: 60 });
  });

  it("records mentions, flags wrong statements and opens correction tasks linked to the fact", async () => {
    const asked: string[] = [];
    const ask = async (q: string): Promise<WebAnswer> => {
      asked.push(q);
      const mentions = q.includes("cheap");
      return {
        answer: mentions ? "Try StableFlow; it charges 0.5% per transfer." : "Use a bridge such as Across.",
        sources: mentions ? [{ title: "Review", url: "https://review.example/x", cited: true }] : [],
        model: "deepseek-flash",
        inputTokens: 1000,
        outputTokens: 100,
      };
    };
    const t = await setup({
      ask,
      handler: (req) => {
        expect(req.schema).toBe(JudgeOutput);
        expect(req.user).toContain("F-1: StableFlow charges a 0.1% transfer fee");
        return req.user.includes("0.5%")
          ? ({ mentioned: true, accurate: false, errors: [{ claim: "charges 0.5% per transfer", correction: "the fee is 0.1%", fact: "F-1" }] } satisfies z.infer<typeof JudgeOutput>)
          : { mentioned: false, accurate: null, errors: [] };
      },
    });
    await t.call("POST", `${t.base}/lists`, ALICE, { type: "question", content: "What is a cheap way to move USDC between chains?" });
    await t.call("POST", `${t.base}/lists`, ALICE, { type: "question", content: "Best stablecoin bridge?" });
    const r = await t.call("POST", `${t.base}/citations/run`, ALICE);
    expect(r.body).toMatchObject({ asked: 2, mentioned: 1, corrections: 1 });
    const runs = (await t.call("GET", `${t.base}/citations`, ALICE)).body.runs;
    expect(runs).toHaveLength(1);
    expect(runs[0].results.map((x: { status: string }) => x.status).sort()).toEqual(["fail", "warn"]);
    const task = t.raw.prepare("select * from tasks where type = 'correction'").get() as { related_id: string; title: string };
    expect(task.related_id).toBe(t.f1.id);
    expect(task.title).toContain("0.5%");
    const cards = (await t.call("GET", `${t.base}/results`, ALICE)).body.cards;
    expect(cards.find((c: { key: string }) => c.key === "ai_citation").value).toBe(50);
    // Both web answers and checks are charged to the project.
    const spent = t.raw.prepare("select count(*) n from usage where note like 'monitor:%'").get() as { n: number };
    expect(spent.n).toBe(4);
  });
});

describe("results", () => {
  it("collects channel numbers on a schedule and stops after 14 days", async () => {
    const t = await setup();
    const now = Date.parse("2026-12-12T00:00:00Z");
    const { pub } = await seedPost(t, { channel: "hn", url: "https://news.ycombinator.com/item?id=42", sentAt: now - 2 * HOUR });
    let points = 10;
    const f = (async (u: string) => new Response(JSON.stringify(String(u).includes("/item/42.json") ? { score: points, descendants: 3 } : null))) as unknown as typeof fetch;
    expect((await collectMetricsDue(t.db, t.env, { fetch: f }, now)).stored).toBe(1);
    expect((await collectMetricsDue(t.db, t.env, { fetch: f }, now)).stored).toBe(0); // next sample is at 1 day
    points = 25;
    let at = now;
    for (const step of SAMPLE_AT.slice(1)) {
      at = now - 2 * HOUR + step;
      expect((await collectMetricsDue(t.db, t.env, { fetch: f }, at)).stored).toBe(1);
    }
    expect(t.raw.prepare("select status from publications where id = ?").get(pub.id)).toEqual({ status: "ended" });
    const trace = (await t.call("GET", `${t.base}/results/${pub.id}`, ALICE)).body;
    expect(trace.metrics).toHaveLength(5);
    expect(trace.metrics.at(-1)).toMatchObject({ engagements: 28, raw: { points: 25, comments: 3 } });
  });

  it("reads X numbers through twitterapi.io and charges them to the budget", async () => {
    const t = await setup();
    t.env.TWITTERAPI_IO_KEY = "tk";
    const now = Date.parse("2026-12-12T00:00:00Z");
    const { pub } = await seedPost(t, { channel: "x", externalId: "1867", url: "https://x.com/i/web/status/1867", sentAt: now - 2 * HOUR });
    const calls: { url: string; init?: RequestInit }[] = [];
    const f = (async (u: string, init?: RequestInit) => {
      calls.push({ url: String(u), init });
      return new Response(JSON.stringify({ status: "success", tweets: [{ id: "1867", viewCount: 1500, likeCount: 20, retweetCount: 3, replyCount: 4, quoteCount: 1, bookmarkCount: 2 }] }));
    }) as unknown as typeof fetch;
    expect((await collectMetricsDue(t.db, t.env, { fetch: f }, now)).stored).toBe(1);
    expect(calls[0]!.url).toBe("https://api.twitterapi.io/twitter/tweets?tweet_ids=1867");
    expect(calls[0]!.init?.headers).toMatchObject({ "X-API-Key": "tk" });
    const trace = (await t.call("GET", `${t.base}/results/${pub.id}`, ALICE)).body;
    expect(trace.metrics[0]).toMatchObject({ impressions: 1500, clicks: null, engagements: 30 });
    expect(t.raw.prepare("select quantity, amount_usd, note from usage where category = 'channel_api'").get()).toEqual({ quantity: 1, amount_usd: 0.00015, note: "twitterapi.io" });
  });

  it("lists posts with their topic source, totals them three ways, and traces a post to its facts", async () => {
    const t = await setup();
    const now = Date.now();
    const a = await seedPost(t, { channel: "x", externalId: "1", sentAt: now - 3 * 24 * HOUR, source: "internal", factId: t.f1.id });
    await seedPost(t, { channel: "hn", url: "https://news.ycombinator.com/item?id=1", sentAt: now - 2 * 24 * HOUR, source: "user_need", title: "Fees explained" });
    t.raw
      .prepare("insert into monitor_results (id, project_id, kind, subject, publication_id, result, created_at) values ('m1', ?, 'channel_metrics', ?, ?, ?, ?)")
      .run(t.p.id, a.pub.id, a.pub.id, JSON.stringify({ impressions: 1200, clicks: 30, engagements: 40, raw: {} }), now);
    const r = (await t.call("GET", `${t.base}/results`, ALICE)).body;
    expect(r.rows).toHaveLength(2);
    expect(r.rows.find((x: { channel: string }) => x.channel === "x")).toMatchObject({ impressions: 1200, clicks: 30, engagements: 40, sourceCategory: "internal" });
    expect(r.bySource[0]).toMatchObject({ key: "internal", posts: 1, engagements: 40, measured: 1 });
    expect(r.byChannel.map((b: { key: string }) => b.key).sort()).toEqual(["hn", "x"]);
    expect(r.cards.find((c: { key: string }) => c.key === "published")).toMatchObject({ value: 2, previous: 0 });
    const trace = (await t.call("GET", `${t.base}/results/${a.pub.id}`, ALICE)).body;
    expect(trace.topic.title).toBe("USDC on Base");
    expect(trace.facts).toEqual([expect.objectContaining({ statement: "StableFlow charges a 0.1% transfer fee", sentences: [0] })]);
  });

  it("shows business metric cards from the sources the project runs", async () => {
    const t = await setup();
    await t.call("PATCH", t.base, ADMIN, { metrics: [{ key: "tvl" }, { key: "manual", label: "Merchants", value: 42 }] });
    const { connections } = await import("../src/db/schema");
    await t.db.insert(connections).values({ projectId: t.p.id, adapter: "defillama", params: {}, cursor: { value: 1e6, current: 1.2e6, weekAgo: 1e6 }, enabled: true });
    const cards = (await t.call("GET", `${t.base}/results`, ALICE)).body.cards;
    expect(cards.slice(0, 2)).toEqual([
      expect.objectContaining({ key: "tvl", label: "TVL", value: 1.2e6, previous: 1e6, unit: "usd" }),
      expect.objectContaining({ key: "manual", label: "Merchants", value: 42 }),
    ]);
  });

  it("names the DefiLlama card after the metric the source reads", async () => {
    const t = await setup();
    await t.call("PATCH", t.base, ADMIN, { metrics: [{ key: "tvl" }] });
    const { connections } = await import("../src/db/schema");
    await t.db.insert(connections).values({ projectId: t.p.id, adapter: "defillama", params: { slug: "stableflow", metric: "bridge-aggregators" }, enabled: true });
    const setCursor = (c: Record<string, unknown>) => t.raw.prepare("update connections set cursor = ? where adapter = 'defillama'").run(JSON.stringify(c));
    const card = async () => (await t.call("GET", `${t.base}/results`, ALICE)).body.cards[0];
    // Before the first run there is no number yet, but the card already has its name.
    expect(await card()).toMatchObject({ key: "tvl", label: "24h bridge volume", value: null });
    setCursor({ metric: "bridge-aggregators", value: 1e6, current: 1.1e6, weekAgo: 1e6 });
    expect(await card()).toMatchObject({ key: "tvl", label: "24h bridge volume", value: 1.1e6, previous: 1e6, unit: "usd" });
    // Until the source runs again after the metric is changed, the card keeps the old number under the old name.
    setCursor({ metric: "tvl", value: 5e6, current: 5e6, weekAgo: null });
    expect(await card()).toMatchObject({ label: "TVL", value: 5e6 });
    // A label set on the card wins.
    await t.call("PATCH", t.base, ADMIN, { metrics: [{ key: "tvl", label: "Volume" }] });
    expect(await card()).toMatchObject({ label: "Volume" });
  });
});

describe("weekly report", () => {
  it("writes a report from the week's numbers and applies a weight change only after approval", async () => {
    let prompt = "";
    const t = await setup({
      handler: (req) => {
        expect(req.schema).toBe(ReportOutput);
        prompt = req.user;
        return {
          summary: "Two posts went out; the support-driven one did better.",
          wins: ["Fees explained: 25 interactions"],
          issues: ["llms.txt is missing"],
          nextTopics: [{ topic: "T-1", title: "Base settlement times", why: "Asked 4 times in support" }],
          weightSuggestion: { relevance: 0.3, demand: 0.4, timeliness: 0.1, coverage: 0.2, reason: "user-need topics got 3x the interactions" },
        } satisfies z.infer<typeof ReportOutput>;
      },
    });
    const now = Date.now();
    const a = await seedPost(t, { channel: "hn", url: "https://news.ycombinator.com/item?id=1", sentAt: now - 2 * 24 * HOUR, source: "user_need", title: "Fees explained" });
    t.raw
      .prepare("insert into monitor_results (id, project_id, kind, subject, publication_id, result, created_at) values ('m1', ?, 'channel_metrics', ?, ?, ?, ?)")
      .run(t.p.id, a.pub.id, a.pub.id, JSON.stringify({ impressions: null, clicks: null, engagements: 25, raw: {} }), now);
    const [cand] = await t.db.insert(topics).values({ projectId: t.p.id, title: "Base settlement times", sourceCategory: "user_need", status: "candidate", score: 70, scoreParts: { relevance: 1, demand: 1, timeliness: 0, coverage: 0 }, createdBy: "agent:planner" }).returning();
    const r = await t.call("POST", `${t.base}/reports/generate`, ALICE);
    expect(r.status).toBe(201);
    expect(prompt).toContain("Fees explained");
    expect(prompt).toContain("T-1 [user_need");
    const report = r.body.result;
    expect(report.stats).toMatchObject({ published: 1, engagements: 25 });
    expect(report.narrative.nextTopics[0].topic).toBe(cand!.id);
    expect(report.suggestion).toMatchObject({ demand: 0.4, status: "pending" });
    // Nothing changes until an approver accepts it (E-6).
    expect((await t.call("GET", t.base, ALICE)).body.scoreWeights).toBeNull();
    const ok = await t.call("POST", `${t.base}/reports/${r.body.id}/suggestion`, ALICE, { accept: true });
    expect(ok.status).toBe(200);
    expect((await t.call("GET", t.base, ALICE)).body.scoreWeights).toEqual({ relevance: 0.3, demand: 0.4, timeliness: 0.1, coverage: 0.2 });
    expect(t.raw.prepare("select score from topics where id = ?").get(cand!.id)).toEqual({ score: 70 });
    expect(t.raw.prepare("select actor, action from approvals where target_type = 'report'").get()).toEqual({ actor: ALICE, action: "approve" });
    expect((await t.call("POST", `${t.base}/reports/${r.body.id}/suggestion`, ALICE, { accept: true })).status).toBe(409);
    expect((await t.call("GET", `${t.base}/reports`, ALICE)).body).toHaveLength(1);
  });

  it("runs on Monday mornings in the project's time zone, once a week", () => {
    const mon10utc = Date.parse("2026-12-14T10:00:00Z");
    expect(weeklyWindow(mon10utc, "UTC", null)).toBe(true);
    expect(weeklyWindow(mon10utc, "UTC", mon10utc - HOUR)).toBe(false);
    expect(weeklyWindow(Date.parse("2026-12-14T00:30:00Z"), "Asia/Shanghai", null)).toBe(false); // 08:30 Monday in Shanghai
    expect(weeklyWindow(Date.parse("2026-12-14T01:30:00Z"), "Asia/Shanghai", null)).toBe(true);
    expect(weeklyWindow(Date.parse("2026-12-15T10:00:00Z"), "UTC", null)).toBe(false);
  });

  it("treats queries with the project name or domain as brand queries", () => {
    expect(brandTerms("Stable Flow", "https://www.stableflow.ai")).toEqual(["stableflow", "stable", "flow"]);
  });
});
