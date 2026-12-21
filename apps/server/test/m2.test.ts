import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ParseRequest } from "../src/agents/model";
import { PlannerOutput } from "../src/agents/planner";
import { SplitFactsSchema } from "../src/agents/factSplitter";
import { collectDue, runSource } from "../src/services/collector";
import { coverageOf, endOfLocalDay, expireTopics, planDue, scoreOf } from "../src/services/planner";
import { scrubPII, SupportOutput } from "../src/services/support";
import { googleAccessToken } from "../src/sources/gsc";
import { ADMIN, makeTestApp, ScriptedModel } from "./helpers";

const ALICE = "alice@example.com";
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));

type Route = (url: string, init?: RequestInit) => unknown;
function fakeFetch(routes: [RegExp, Route][]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    for (const [re, fn] of routes) {
      if (re.test(url)) {
        const out = fn(url, init);
        if (out instanceof Response) return out;
        return new Response(JSON.stringify(out), { status: 200 });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}

type Handler = (req: ParseRequest<z.ZodType>) => unknown;
async function setup(handler: Handler = () => ({})) {
  const model = new ScriptedModel(handler);
  const t = makeTestApp({ model });
  t.env.MASTER_KEY = KEY;
  const p = (await t.call("POST", "/api/projects", ADMIN, { name: "StableFlow", contentLanguage: "en", timezone: "UTC" })).body;
  await t.call("POST", `/api/projects/${p.id}/members`, ADMIN, { email: ALICE });
  const f1 = (await t.call("POST", `/api/projects/${p.id}/facts`, ALICE, { statement: "StableFlow supports USDC on Base", verify: true })).body;
  await t.call("POST", `/api/projects/${p.id}/status`, ADMIN, { status: "trial" });
  const base = `/api/projects/${p.id}`;
  const ctx = (projectId: string) => ({ db: t.db, model, projectId });
  const conn = async (adapter: string, params: Record<string, string>, credentials?: Record<string, string>) => {
    const r = await t.call("PUT", `${base}/connections/${adapter}`, ADMIN, { params, credentials });
    expect(r.status).toBe(200);
    return t.raw.prepare("select * from connections where adapter = ?").get(adapter) as Record<string, unknown>;
  };
  const connRow = async (adapter: string) => {
    const { connections } = await import("../src/db/schema");
    const { eq } = await import("drizzle-orm");
    const [c] = await t.db.select().from(connections).where(eq(connections.adapter, adapter));
    return c!;
  };
  return { ...t, model, p, base, f1, ctx, conn, connRow };
}

const release = (id: number, at: string) => ({ id, name: `v1.${id}`, tag_name: `v1.${id}`, html_url: `https://github.com/o/r/releases/${id}`, body: "notes", published_at: at, draft: false });

describe("sources", () => {
  it("collects GitHub releases and merged PRs, without duplicates", async () => {
    const t = await setup();
    await t.conn("github", { repo: "o/r" });
    const now = Date.parse("2026-12-12T00:00:00Z");
    const f = fakeFetch([
      [/\/releases/, () => [release(1, "2026-12-10T00:00:00Z"), release(0, "2026-01-01T00:00:00Z")]],
      [/\/pulls/, () => [{ number: 7, title: "Add Base", html_url: "https://github.com/o/r/pull/7", body: "", merged_at: "2026-12-11T00:00:00Z" }, { number: 8, title: "closed", html_url: "x", body: "", merged_at: null }]],
    ]);
    const r1 = await runSource(t.db, t.env, await t.connRow("github"), { fetch: f.impl }, now);
    expect(r1).toMatchObject({ ok: true, read: 2, stored: 2 });
    const r2 = await runSource(t.db, t.env, await t.connRow("github"), { fetch: f.impl }, now);
    expect(r2).toMatchObject({ ok: true, stored: 0 });
    const sigs = (await t.call("GET", `${t.base}/signals`, ALICE)).body;
    expect(sigs.map((s: { summary: string }) => s.summary).sort()).toEqual(["o/r merged #7: Add Base", "o/r released v1.1"]);
  });

  it("searches Hacker News for the project's keywords", async () => {
    const t = await setup();
    await t.call("POST", `${t.base}/lists`, ALICE, { type: "keyword", content: "stablecoin payments" });
    await t.conn("hn", {});
    const f = fakeFetch([
      [/hn\.algolia\.com.*query=stablecoin\+payments/, () => ({ hits: [{ objectID: "42", title: "Stablecoin payments are taking off", url: "https://ex.com", points: 120, num_comments: 80, created_at_i: 1765400000 }, { objectID: "43", title: "low", url: null, points: 1, num_comments: 0, created_at_i: 1765400000 }] })],
    ]);
    const r = await runSource(t.db, t.env, await t.connRow("hn"), { fetch: f.impl });
    expect(r).toMatchObject({ ok: true, stored: 1 });
    const [s] = (await t.call("GET", `${t.base}/signals`, ALICE)).body;
    expect(s).toMatchObject({ kind: "discussion", url: "https://news.ycombinator.com/item?id=42" });
  });

  it("records DefiLlama numbers only when they move past the threshold", async () => {
    const t = await setup();
    await t.conn("defillama", { slug: "stableflow", threshold: "10" });
    let tvl = 1_000_000;
    const f = fakeFetch([[/api\.llama\.fi\/tvl\/stableflow/, () => tvl]]);
    const day = 86400_000;
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0)).stored).toBe(1);
    tvl = 1_050_000;
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0 + day)).stored).toBe(0);
    tvl = 1_200_000;
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0 + 2 * day)).stored).toBe(1);
    const [latest] = (await t.call("GET", `${t.base}/signals`, ALICE)).body;
    expect(latest.summary).toBe("stableflow TVL: $1.20M (+20.0% since 2026-12-01)");
  });

  it("reads a bridge aggregator's 24h volume from DefiLlama, with the same threshold", async () => {
    const t = await setup();
    await t.conn("defillama", { slug: "stableflow", metric: "bridge-aggregators", threshold: "10" });
    let volume = 1_000_000;
    const f = fakeFetch([[/api\.llama\.fi\/summary\/bridge-aggregators\/stableflow\?/, () => ({ name: "StableFlow", total24h: volume, total30d: 30_100_000 })]]);
    const day = 86400_000;
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    expect(await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0)).toMatchObject({ ok: true, stored: 1 });
    expect(f.calls[0]!.url).toBe("https://api.llama.fi/summary/bridge-aggregators/stableflow?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true");
    volume = 1_050_000;
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0 + day)).stored).toBe(0);
    volume = 1_200_000;
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0 + 2 * day)).stored).toBe(1);
    const sigs = (await t.call("GET", `${t.base}/signals`, ALICE)).body;
    expect(sigs.map((s: { summary: string }) => s.summary)).toEqual(["stableflow 24h bridge volume: $1.20M (+20.0% since 2026-12-01)", "stableflow 24h bridge volume: $1.00M"]);
    expect(sigs[0]).toMatchObject({ kind: "metric", url: "https://defillama.com/protocol/stableflow" });
    expect((await t.connRow("defillama")).cursor).toMatchObject({ metric: "bridge-aggregators", value: 1_200_000, current: 1_200_000 });
  });

  it("starts DefiLlama numbers over when the metric is changed", async () => {
    const t = await setup();
    await t.conn("defillama", { slug: "stableflow" });
    const f = fakeFetch([
      [/api\.llama\.fi\/tvl\/stableflow/, () => 10_000_000],
      [/api\.llama\.fi\/summary\/bridge-aggregators\/stableflow\?/, () => ({ total24h: 1_000_000 })],
    ]);
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0)).stored).toBe(1);
    await t.conn("defillama", { slug: "stableflow", metric: "bridge-aggregators" });
    expect((await runSource(t.db, t.env, await t.connRow("defillama"), { fetch: f.impl }, t0 + 86400_000)).stored).toBe(1);
    // No "-90.0% since 2026-12-01": that would compare a day's volume with the TVL.
    const [latest] = (await t.call("GET", `${t.base}/signals`, ALICE)).body;
    expect(latest.summary).toBe("stableflow 24h bridge volume: $1.00M");
    await t.call("PATCH", t.base, ADMIN, { metrics: [{ key: "tvl" }] });
    const [card] = (await t.call("GET", `${t.base}/results`, ALICE)).body.cards;
    expect(card).toMatchObject({ key: "tvl", label: "24h bridge volume", value: 1_000_000, previous: null, unit: "usd" });
  });

  it("turns new Notion lines into a product-change signal and pending facts", async () => {
    const splitterCalls: string[] = [];
    const t = await setup((req) => {
      if (req.schema === SplitFactsSchema) {
        splitterCalls.push(req.user);
        return { facts: [{ statement: "StableFlow supports Arbitrum.", category: "product", sourceUrl: null }] };
      }
      return {};
    });
    await t.conn("notion", { pageIds: "abc" }, { token: "secret_x" });
    let lines = ["StableFlow product page", "Supports Base."];
    const f = fakeFetch([[/api\.notion\.com\/v1\/blocks\/abc\/children/, () => ({ results: lines.map((l, i) => ({ id: `b${i}`, type: "paragraph", paragraph: { rich_text: [{ plain_text: l }] } })), has_more: false, next_cursor: null })]]);
    const deps = { fetch: f.impl, agentCtx: t.ctx };
    expect((await runSource(t.db, t.env, await t.connRow("notion"), deps)).stored).toBe(0); // baseline
    lines = [...lines, "Now also supports Arbitrum."];
    expect((await runSource(t.db, t.env, await t.connRow("notion"), deps)).stored).toBe(1);
    expect(splitterCalls[0]).toContain("Now also supports Arbitrum.");
    expect(splitterCalls[0]).not.toContain("Supports Base.");
    const pending = (await t.call("GET", `${t.base}/facts?status=pending`, ALICE)).body;
    expect(pending.map((x: { statement: string }) => x.statement)).toEqual(["StableFlow supports Arbitrum."]);
    expect(f.calls[0]!.init?.headers).toMatchObject({ authorization: "Bearer secret_x" });
  });

  it("signs a Google service-account JWT and reads Search Console queries", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----\n`;
    let assertion = "";
    const f = fakeFetch([
      [/oauth2\.googleapis\.com\/token/, (_u, init) => {
        assertion = new URLSearchParams(String(init!.body)).get("assertion")!;
        return { access_token: "ya29.token" };
      }],
      [/searchAnalytics\/query/, () => ({ rows: [{ keys: ["usdc base fees"], clicks: 3, impressions: 140, position: 8.2 }] })],
    ]);
    const token = await googleAccessToken(f.impl, { client_email: "sa@x.iam.gserviceaccount.com", private_key: pem }, "scope");
    expect(token).toBe("ya29.token");
    const [h, c, s] = assertion.split(".");
    const sig = Uint8Array.from(atob(s!.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, sig, new TextEncoder().encode(`${h}.${c}`))).toBe(true);

    const t = await setup();
    await t.conn("gsc", { siteUrl: "sc-domain:stableflow.ai" }, { serviceAccountJson: JSON.stringify({ client_email: "sa@x", private_key: pem }) });
    const r = await runSource(t.db, t.env, await t.connRow("gsc"), { fetch: f.impl });
    expect(r).toMatchObject({ ok: true, stored: 1 });
    expect(f.calls.at(-1)!.url).toContain(encodeURIComponent("sc-domain:stableflow.ai"));
  });

  it("backs off on rate limits, retries twice, then opens a task", async () => {
    const t = await setup();
    await t.conn("github", { repo: "o/r" });
    const limited = fakeFetch([[/github/, () => new Response("slow down", { status: 429, headers: { "retry-after": "60" } })]]);
    const now = Date.now();
    await runSource(t.db, t.env, await t.connRow("github"), { fetch: limited.impl }, now);
    let c = await t.connRow("github");
    expect(c.retryAfter).toBe(now + 60_000);
    expect(c.failures).toBe(0);
    const broken = fakeFetch([[/github/, () => new Response("boom", { status: 500 })]]);
    for (let i = 0; i < 3; i++) await runSource(t.db, t.env, await t.connRow("github"), { fetch: broken.impl }, now);
    c = await t.connRow("github");
    expect(c.lastError).toMatch(/500/);
    const todo = (await t.call("GET", `${t.base}/todo`, ALICE)).body;
    expect(todo.openTasks.filter((x: { type: string }) => x.type === "source_failed")).toHaveLength(1);
  });

  it("skips paused projects and sources that are not due", async () => {
    const t = await setup();
    await t.conn("github", { repo: "o/r" });
    const f = fakeFetch([[/releases/, () => []], [/pulls/, () => []]]);
    expect(await collectDue(t.db, t.env, { fetch: f.impl })).toHaveLength(1);
    expect(await collectDue(t.db, t.env, { fetch: f.impl })).toHaveLength(0); // not due again for an hour
    await t.call("POST", `/api/projects/${t.p.id}/status`, ADMIN, { status: "archived" });
    expect(await collectDue(t.db, t.env, { fetch: f.impl }, Date.now() + 2 * 3600_000)).toHaveLength(0);
  });

  it("verifies GitHub webhook signatures", async () => {
    const t = await setup();
    await t.conn("github", { repo: "o/r", webhookSecret: "s3cret" });
    const body = JSON.stringify({ action: "published", release: release(9, "2026-12-12T00:00:00Z"), repository: { full_name: "o/r" } });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("s3cret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const send = (s: string) => t.app.request(`/api/hooks/github/${t.p.id}`, { method: "POST", headers: { "x-github-event": "release", "x-hub-signature-256": `sha256=${s}`, "content-type": "application/json" }, body }, t.env);
    expect((await send("0".repeat(64))).status).toBe(401);
    const ok = await send(sig);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, stored: 1 });
  });
});

describe("off-limits topics and support logs", () => {
  it("alerts on signals that touch an off-limits topic and keeps them from the planner", async () => {
    const seen: string[] = [];
    const t = await setup((req) => {
      seen.push(req.user);
      return { topics: [], merges: [] };
    });
    await t.call("POST", `${t.base}/lists`, ALICE, { type: "banned_topic", content: "depeg" });
    await t.conn("github", { repo: "o/r" });
    const f = fakeFetch([[/releases/, () => [{ ...release(3, new Date().toISOString()), name: "Fix depeg handling" }, release(4, new Date().toISOString())]], [/pulls/, () => []]]);
    await runSource(t.db, t.env, await t.connRow("github"), { fetch: f.impl });
    const sigs = (await t.call("GET", `${t.base}/signals`, ALICE)).body as { status: string; bannedTopic: string | null }[];
    expect(sigs.find((s) => s.bannedTopic === "depeg")?.status).toBe("alerted");
    expect((await t.call("GET", `${t.base}/todo`, ALICE)).body.openTasks.some((x: { type: string }) => x.type === "signal_alert")).toBe(true);
    await t.call("POST", `${t.base}/topics/plan`, ALICE);
    expect(seen[0]).not.toContain("depeg");
    expect(seen[0]).toContain("v1.4");
  });

  it("groups new Zendesk tickets into support signals, without personal data", async () => {
    const seen: string[] = [];
    const t = await setup((req) => {
      seen.push(req.user);
      return { questions: [{ question: "How long does a Base withdrawal take?", count: 3, example: null }] } satisfies z.infer<typeof SupportOutput>;
    });
    const now = Date.parse("2026-12-12T00:00:00Z");
    await t.conn("zendesk", { subdomain: "stableflow" }, { email: "ops@example.com", apiToken: "zd_x" });
    const ticket = (id: number, at: string) => ({ id, subject: "Withdrawal slow", description: `sent from 0x${"d".repeat(40)}, mail me at carol@mail.com`, created_at: at });
    const f = fakeFetch([
      [/page=2/, () => ({ results: [ticket(3, "2026-12-11T10:00:00Z")], next_page: null })],
      [/stableflow\.zendesk\.com\/api\/v2\/search\.json/, () => ({ results: [ticket(1, "2026-12-01T10:00:00Z"), ticket(2, "2026-12-10T10:00:00Z")], next_page: "https://stableflow.zendesk.com/api/v2/search.json?page=2" })],
    ]);
    const r = await runSource(t.db, t.env, await t.connRow("zendesk"), { fetch: f.impl, agentCtx: t.ctx }, now);
    expect(r).toMatchObject({ ok: true, stored: 1 });
    expect(f.calls).toHaveLength(2);
    expect(decodeURIComponent(f.calls[0]!.url)).toContain("created>=2026-12-05");
    expect(f.calls[0]!.init?.headers).toMatchObject({ authorization: `Basic ${btoa("ops@example.com/token:zd_x")}` });
    expect(seen[0]!.match(/--- ticket/g)).toHaveLength(2); // the Dec 1 ticket is before the window
    expect(seen[0]).not.toMatch(/0xdddd|carol@mail/);
    const signals = (await t.call("GET", `${t.base}/signals`, ALICE)).body;
    expect(signals[0]).toMatchObject({ source: "zendesk", kind: "support" });
    expect((await t.connRow("zendesk")).cursor).toEqual({ since: now });
  });

  it("removes personal data before the model sees a support log", async () => {
    const seen: string[] = [];
    const t = await setup((req) => {
      seen.push(req.user);
      return { questions: [{ question: "How long does a Base withdrawal take?", count: 4, example: "user asked about 0x" + "a".repeat(40) }, { question: "once", count: 1, example: null }] } satisfies z.infer<typeof SupportOutput>;
    });
    const log = `alice@mail.com: my wallet 0x${"b".repeat(40)} tx 0x${"c".repeat(64)} still pending, call +1 415 555 0100\nbob: withdrawal to Base slow?`;
    const r = await t.call("POST", `${t.base}/signals/support`, ALICE, { text: log });
    expect(r.status).toBe(201);
    expect(seen[0]).not.toMatch(/alice@mail|0xbbbb|0xcccc|415 555/);
    expect(seen[0]).toContain("[wallet]");
    expect(r.body).toHaveLength(1);
    expect(r.body[0].detail).toContain("[wallet]");
    expect(scrubPII("2026-12-11 sent 1000 USDC")).toBe("2026-12-11 sent 1000 USDC");
  });
});

describe("planner", () => {
  async function withSignals(reply: z.infer<typeof PlannerOutput>) {
    const calls: string[] = [];
    const t = await setup((req) => {
      calls.push(req.user);
      return reply;
    });
    await t.conn("github", { repo: "o/r" });
    const now = new Date().toISOString();
    const f = fakeFetch([[/releases/, () => [release(1, now), release(2, now)]], [/pulls/, () => []]]);
    await runSource(t.db, t.env, await t.connRow("github"), { fetch: f.impl });
    return { ...t, calls };
  }

  it("creates scored candidate topics with evidence and fact coverage", async () => {
    const t = await withSignals({
      topics: [
        { title: "What v1.2 changes for merchants", angle: "a", contentType: "short_post", mixCategory: "product", sourceCategory: "internal", targetMetric: null, signals: ["S-1", "S-2"], relevance: 1, demand: 0.5, timeliness: 1, facts: ["F-1"], missingFacts: ["v1.2 fee change"] },
        { title: "no evidence", angle: "a", contentType: "x", mixCategory: "trend", sourceCategory: "external_trend", targetMetric: null, signals: ["S-99"], relevance: 1, demand: 1, timeliness: 1, facts: [], missingFacts: [] },
      ],
      merges: [],
    });
    const r = (await t.call("POST", `${t.base}/topics/plan`, ALICE)).body;
    expect(t.calls[0]).toContain("F-1: StableFlow supports USDC on Base");
    expect(r.created).toHaveLength(1);
    const topic = r.created[0];
    expect(topic).toMatchObject({ status: "candidate", mixCategory: "product", factCoverage: { factIds: [t.f1.id], missing: ["v1.2 fee change"] } });
    expect(topic.scoreParts.coverage).toBe(0.5);
    expect(topic.score).toBe(scoreOf({ relevance: 1, demand: 0.5, timeliness: 1, coverage: 0.5 }, null));
    expect(topic.evidenceUrls).toHaveLength(2);
    const ev = (await t.call("GET", `${t.base}/topics/evidence?ids=${topic.id}`, ALICE)).body;
    expect(ev).toHaveLength(2);
    expect((await t.call("GET", `${t.base}/signals?status=used`, ALICE)).body).toHaveLength(2);

    // T-6: approving opens tasks for missing facts.
    await t.call("POST", `${t.base}/topics/${topic.id}/decision`, ALICE, { decision: "approve" });
    const todo = (await t.call("GET", `${t.base}/todo`, ALICE)).body;
    expect(todo.openTasks.map((x: { title: string }) => x.title)).toContain("v1.2 fee change");
  });

  it("fast-tracks trends: a task now, expiry at the end of the day", async () => {
    const t = await withSignals({
      topics: [{ title: "Stablecoin bill passes", angle: "a", contentType: "short_post", mixCategory: "trend", sourceCategory: "external_trend", targetMetric: null, signals: ["S-1"], relevance: 0.8, demand: 0.9, timeliness: 1, facts: [], missingFacts: [] }],
      merges: [],
    });
    const r = (await t.call("POST", `${t.base}/topics/plan`, ALICE)).body;
    const topic = r.created[0];
    expect(topic.expiresAt).toBe(endOfLocalDay(Date.now(), "UTC"));
    expect((await t.call("GET", `${t.base}/signals?status=skipped`, ALICE)).body).toHaveLength(1);
    expect((await t.call("GET", `${t.base}/todo`, ALICE)).body.openTasks.some((x: { type: string }) => x.type === "trend_topic")).toBe(true);
    await expireTopics(t.db, topic.expiresAt + 1);
    expect((await t.call("GET", `${t.base}/topics`, ALICE)).body[0].status).toBe("expired");
  });

  it("adds evidence to an existing topic instead of duplicating it (T-9)", async () => {
    const t = await withSignals({ topics: [], merges: [{ topic: "T-1", signals: ["S-1"] }] });
    const existing = (await t.call("POST", `${t.base}/topics`, ALICE, { title: "v1 launch" })).body;
    const r = (await t.call("POST", `${t.base}/topics/plan`, ALICE)).body;
    expect(r).toMatchObject({ created: [], merged: 1 });
    expect((await t.call("GET", `${t.base}/topics/evidence?ids=${existing.id}`, ALICE)).body).toHaveLength(1);
  });

  it("merges two topics by hand", async () => {
    const t = await setup();
    const a = (await t.call("POST", `${t.base}/topics`, ALICE, { title: "A", evidenceUrls: ["https://a.com"] })).body;
    const b = (await t.call("POST", `${t.base}/topics`, ALICE, { title: "B", evidenceUrls: ["https://b.com"] })).body;
    const into = (await t.call("POST", `${t.base}/topics/${a.id}/merge`, ALICE, { into: b.id })).body;
    expect(into.evidenceUrls.sort()).toEqual(["https://a.com", "https://b.com"]);
    const list = (await t.call("GET", `${t.base}/topics`, ALICE)).body as { id: string; status: string }[];
    expect(list.find((x) => x.id === a.id)!.status).toBe("merged");
  });

  it("runs daily, sooner for fresh discussions, and never for paused projects", async () => {
    const t = await withSignals({ topics: [], merges: [] });
    const now = Date.now();
    expect(await planDue(t.db, t.ctx, now)).toHaveLength(1);
    expect(await planDue(t.db, t.ctx, now + 3600_000)).toHaveLength(0);
    expect(await planDue(t.db, t.ctx, now + 24 * 3600_000)).toHaveLength(1);
    await t.call("POST", `/api/projects/${t.p.id}/status`, ADMIN, { status: "archived" });
    expect(await planDue(t.db, t.ctx, now + 48 * 3600_000)).toHaveLength(0);
  });

  it("reports the content mix and rescoring follows the weights", async () => {
    const t = await setup();
    const mix = (await t.call("GET", `${t.base}/topics/mix`, ALICE)).body;
    expect(mix.map((m: { category: string }) => m.category)).toEqual(["product", "tutorial", "proof", "trend"]);
    expect(mix[0]).toMatchObject({ target: 0.4, actual: 0, state: "ok" });
    expect(coverageOf(0, 0)).toBe(0);
    expect(scoreOf({ relevance: 1, demand: 0, timeliness: 0, coverage: 0 }, { relevance: 1, demand: 0, timeliness: 0, coverage: 0 })).toBe(100);
    expect((await t.call("PATCH", `/api/projects/${t.p.id}`, ADMIN, { scoreWeights: { relevance: 1, demand: 1, timeliness: 1, coverage: 1 } })).status).toBe(200);
  });

  it("computes the end of a local day", () => {
    const noonUtc = Date.parse("2026-12-12T12:00:00Z");
    expect(new Date(endOfLocalDay(noonUtc, "UTC")).toISOString()).toBe("2026-12-13T00:00:00.000Z");
    expect(new Date(endOfLocalDay(noonUtc, "Asia/Shanghai")).toISOString()).toBe("2026-12-12T16:00:00.000Z");
  });
});
