import { afterEach, describe, expect, it, vi } from "vitest";
import { articleFile, slugify, WebsiteAdapter } from "../src/adapters/website";
import { runAgent } from "../src/agents/runner";
import { connections, drafts, logs, publications, tasks, usage } from "../src/db/schema";
import { budgetAlerts } from "../src/services/budget";
import { channelMode } from "../src/services/connections";
import { publishDue, websiteMergeDue } from "../src/services/publications";
import { ADMIN, makeTestApp, ScriptedModel } from "./helpers";
import { eq } from "drizzle-orm";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

async function project(t: ReturnType<typeof makeTestApp>, body: Record<string, unknown> = {}) {
  const r = await t.call("POST", "/api/projects", ADMIN, { name: "freeui", domain: "freeui.dev", contentLanguage: "en", timezone: "UTC", ...body });
  expect(r.status).toBe(201);
  return r.body as { id: string; contentMix: Record<string, number>; metrics: { key: string; value?: number }[] };
}

describe("M4 templates and copying (P-3)", () => {
  it("lists templates and applies one on create", async () => {
    const t = makeTestApp();
    const list = (await t.call("GET", "/api/projects/templates", ADMIN)).body as { id: string }[];
    expect(list.map((x) => x.id)).toEqual(["crypto", "devtool"]);
    expect((await t.call("GET", "/api/projects/templates", "someone@example.com")).status).toBe(403);

    const p = await project(t, { template: "devtool" });
    const conns = (await t.call("GET", `/api/projects/${p.id}/connections`, ADMIN)).body.connections as { adapter: string; hasCredentials: boolean }[];
    expect(conns.length).toBeGreaterThan(0);
    expect(conns.every((c) => !c.hasCredentials)).toBe(true);
    expect(p.metrics.some((m) => m.key === "github_stars")).toBe(true);
    expect((await t.call("POST", "/api/projects", ADMIN, { name: "x", template: "nope" })).status).toBe(400);
  });

  it("copies channels, mix, rules and metrics, never facts, credentials or the website repo", async () => {
    const t = makeTestApp();
    t.env.MASTER_KEY = KEY;
    const src = await project(t, { name: "StableFlow", finance: true });
    const base = `/api/projects/${src.id}`;
    await t.call("PATCH", base, ADMIN, { contentMix: { product: 0.1, tutorial: 0.5, proof: 0.3, trend: 0.1 }, metrics: [{ key: "manual", label: "Signups", value: 42 }, { key: "tvl" }] });
    await t.call("PUT", `${base}/connections/x`, ADMIN, { credentials: { apiKey: "a", apiSecret: "b", accessToken: "c", accessSecret: "d" } });
    await t.call("PUT", `${base}/connections/website`, ADMIN, { params: { repo: "acme/site", path: "content/blog", urlPattern: "https://acme.dev/blog/{slug}", mergeMode: "auto" }, credentials: { token: "ghp_x" } });
    await t.call("POST", `${base}/facts`, ADMIN, { statement: "StableFlow charges 0.1%", verify: true });
    await t.call("POST", `${base}/lists`, ADMIN, { type: "banned_topic", content: "price predictions" });

    const copy = await project(t, { name: "Copy", copyFrom: src.id });
    const cb = `/api/projects/${copy.id}`;
    expect(copy.contentMix).toMatchObject({ product: 0.1, tutorial: 0.5 });
    expect(copy.metrics).toEqual([{ key: "manual", label: "Signups" }, { key: "tvl" }]);
    const conns = (await t.call("GET", `${cb}/connections`, ADMIN)).body.connections as { adapter: string; hasCredentials: boolean; params: Record<string, string> | null }[];
    expect(conns.map((c) => c.adapter).sort()).toEqual(["website", "x"]);
    expect(conns.every((c) => !c.hasCredentials)).toBe(true);
    const web = conns.find((c) => c.adapter === "website")!;
    expect(web.params).toEqual({ path: "content/blog", mergeMode: "auto" });
    expect(await channelMode(t.db, copy.id, "website")).toBe("manual");
    expect((await t.call("GET", `${cb}/facts`, ADMIN)).body).toHaveLength(0);
    const lists = (await t.call("GET", `${cb}/lists`, ADMIN)).body as { type: string; content: string }[];
    expect(lists.some((l) => l.type === "banned_topic" && l.content === "price predictions")).toBe(true);
    expect(lists.filter((l) => l.type === "banned_phrase").length).toBeGreaterThan(0);
  });
});

describe("M4 budget (P-9)", () => {
  it("alerts once per month at 80% and 100%, and stops automatic generation at 100%", async () => {
    const t = makeTestApp();
    const p = await project(t, { monthlyBudgetUsd: 10 });
    await t.call("POST", `/api/projects/${p.id}/status`, ADMIN, { status: "trial" });
    const now = Date.now();
    const spend = (amountUsd: number) => t.db.insert(usage).values({ projectId: p.id, category: "model", quantity: 1, amountUsd, note: "test", createdAt: now });
    const budgetTasks = async () => (await t.db.select().from(tasks).where(eq(tasks.projectId, p.id))).filter((x) => x.type === "budget");

    await spend(5);
    await budgetAlerts(t.db, now);
    expect(await budgetTasks()).toHaveLength(0);

    await spend(3.5);
    await budgetAlerts(t.db, now);
    await budgetAlerts(t.db, now);
    expect((await budgetTasks()).map((x) => x.relatedId)).toEqual([`budget:${new Date(now).toISOString().slice(0, 7)}:80`]);

    await spend(2);
    await budgetAlerts(t.db, now);
    expect(await budgetTasks()).toHaveLength(2);
    const ctx = { db: t.db, model: new ScriptedModel(() => ({})), projectId: p.id };
    await expect(runAgent(ctx, "planner", "cron", "x", async () => ({ result: 1, outputIds: [], usedModel: "m", inputTokens: 0, outputTokens: 0 }))).rejects.toThrow(/budget/);
    const proj = (await t.call("GET", `/api/projects/${p.id}`, ADMIN)).body;
    expect(proj.budget.exhausted).toBe(true);
  });
});

/** A tiny GitHub: one repo, PRs, checks. */
function fakeGitHub(opts: { checks?: "success" | "failure" | "running"; mergeStatus?: number } = {}) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const state = { merged: false, closed: false, files: new Map<string, string>() };
  state.files.set("content/blog/why-freeui.md", "old");
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.pathname;
    calls.push({ method, path: path + url.search, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (method === "GET" && path === "/repos/acme/site") return json({ full_name: "acme/site", default_branch: "main", permissions: { push: true } });
    if (method === "GET" && path === "/repos/acme/site/git/ref/heads/main") return json({ object: { sha: "base123" } });
    if (method === "GET" && path.startsWith("/repos/acme/site/contents/")) {
      const f = decodeURIComponent(path.slice("/repos/acme/site/contents/".length));
      return state.files.has(f) ? json({ sha: "f" }) : json({ message: "Not Found" }, 404);
    }
    if (method === "POST" && path === "/repos/acme/site/git/refs") return json({ ref: body.ref }, 201);
    if (method === "PUT" && path.startsWith("/repos/acme/site/contents/")) {
      state.files.set(path.slice("/repos/acme/site/contents/".length), atob(body.content));
      return json({ content: {} }, 201);
    }
    if (method === "POST" && path === "/repos/acme/site/pulls") return json({ number: 7, html_url: "https://github.com/acme/site/pull/7" }, 201);
    if (method === "GET" && path === "/repos/acme/site/pulls/7")
      return json({ number: 7, state: state.closed || state.merged ? "closed" : "open", merged: state.merged, html_url: "https://github.com/acme/site/pull/7", head: { sha: "head7" } });
    if (method === "GET" && path === "/repos/acme/site/commits/head7/check-runs") {
      const c = opts.checks ?? "success";
      return json({ check_runs: [{ name: "build", status: c === "running" ? "in_progress" : "completed", conclusion: c === "running" ? null : c }] });
    }
    if (method === "GET" && path === "/repos/acme/site/commits/head7/status") return json({ state: "success", total_count: 0 });
    if (method === "PUT" && path === "/repos/acme/site/pulls/7/merge") {
      const s = opts.mergeStatus ?? 200;
      if (s === 200) state.merged = true;
      return json({ message: s === 200 ? "merged" : "Required review missing" }, s);
    }
    if (method === "PATCH" && path === "/repos/acme/site/pulls/7") {
      state.closed = true;
      return json({});
    }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  }) as typeof fetch;
  return { impl, calls, state };
}

const PARAMS = { repo: "acme/site", path: "content/blog", urlPattern: "https://freeui.dev/blog/{slug}", mergeMode: "auto" as const };

describe("M4 website channel", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("slugs and article files", () => {
    expect(slugify("Why FreeUI? A copy-paste registry")).toBe("why-freeui-a-copy-paste-registry");
    expect(slugify("为什么选择 freeui", new Date("2026-12-12T00:00:00Z"))).toBe("freeui");
    expect(slugify("为什么", new Date("2026-12-12T00:00:00Z"))).toBe("post-20261212");
    const f = articleFile({ title: 'Say "hi"', body: "First sentence. Second one.\n\nMore." }, new Date("2026-12-12T00:00:00Z"));
    expect(f).toContain('title: "Say \\"hi\\""');
    expect(f).toContain("date: 2026-12-12");
    expect(f).toContain('description: "First sentence."');
  });

  it("opens a PR on a fresh branch, never overwriting an existing article", async () => {
    const gh = fakeGitHub();
    const a = new WebsiteAdapter(PARAMS, { token: "t" }, gh.impl);
    const out = await a.publish({ title: "Why freeui", body: "freeui is a registry." });
    expect(out.pending).toBe(true);
    expect(out.url).toBe("https://github.com/acme/site/pull/7");
    expect(out.externalId).toMatch(/^7:why-freeui-[0-9a-f]{4}$/);
    const put = gh.calls.find((c) => c.method === "PUT" && c.path.includes("/contents/"))!;
    expect(put.body.branch).toMatch(/^ai-promotion\//);
    expect(gh.calls.some((c) => c.method === "PUT" && c.path.includes("/contents/") && c.body.branch === "main")).toBe(false);
    const pr = gh.calls.find((c) => c.method === "POST" && c.path.endsWith("/pulls"))!;
    expect(pr.body.base).toBe("main");
    expect(gh.state.files.get("content/blog/why-freeui.md")).toBe("old");
  });

  it("merges only after checks pass and respects branch protection and manual mode", async () => {
    expect(await new WebsiteAdapter(PARAMS, { token: "t" }, fakeGitHub({ checks: "running" }).impl).checkMerge("7:hello")).toEqual({ state: "waiting", reason: "checks are running" });
    expect((await new WebsiteAdapter(PARAMS, { token: "t" }, fakeGitHub({ checks: "failure" }).impl).checkMerge("7:hello")).state).toBe("failed");
    expect((await new WebsiteAdapter(PARAMS, { token: "t" }, fakeGitHub({ mergeStatus: 405 }).impl).checkMerge("7:hello")).state).toBe("waiting");
    const manual = fakeGitHub();
    expect((await new WebsiteAdapter({ ...PARAMS, mergeMode: "manual" }, { token: "t" }, manual.impl).checkMerge("7:hello")).state).toBe("waiting");
    expect(manual.calls.some((c) => c.path.endsWith("/merge"))).toBe(false);
    expect(await new WebsiteAdapter(PARAMS, { token: "t" }, fakeGitHub().impl).checkMerge("7:hello")).toEqual({ state: "merged", url: "https://freeui.dev/blog/hello" });
  });

  it("approve → PR → merged → sent, end to end through the publisher", async () => {
    const t = makeTestApp();
    t.env.MASTER_KEY = KEY;
    const p = await project(t);
    const base = `/api/projects/${p.id}`;
    expect(await channelMode(t.db, p.id, "website")).toBe("manual");
    expect((await t.call("PUT", `${base}/connections/website`, ADMIN, { params: { repo: "not a repo" } })).status).toBe(400);
    expect((await t.call("PUT", `${base}/connections/website`, ADMIN, { params: { ...PARAMS, urlPattern: "https://x" } })).status).toBe(400);
    const saved = await t.call("PUT", `${base}/connections/website`, ADMIN, { params: { ...PARAMS, junk: "x" }, credentials: { token: "ghp_secret" } });
    expect(saved.status).toBe(200);
    expect(saved.body.params).toEqual(PARAMS);
    expect(JSON.stringify(saved.body)).not.toContain("ghp_secret");
    expect(await channelMode(t.db, p.id, "website")).toBe("auto");
    const channels = (await t.call("GET", `${base}/channels`, ADMIN)).body as { id: string; mode: string }[];
    expect(channels.find((c) => c.id === "website")!.mode).toBe("auto");

    await t.call("POST", `${base}/status`, ADMIN, { status: "trial" });
    const [d] = await t.db.insert(drafts).values({ projectId: p.id, channel: "website", type: "article", title: "Hello freeui", sentences: [{ text: "Hi.", factIds: [], needsFact: false }], status: "scheduled", checks: { issues: [], checkedAt: Date.now() } as never }).returning();
    const [pub] = await t.db.insert(publications).values({ projectId: p.id, draftId: d!.id, channel: "website", title: "Hello freeui", body: "Hi.", scheduledAt: Date.now() - 1000 }).returning();

    const gh = fakeGitHub();
    vi.stubGlobal("fetch", gh.impl);
    // Trial: a person confirms first (P-5).
    t.env.ENVIRONMENT = "production";
    expect(await publishDue(t.db, t.env)).toEqual([]);
    t.env.ENVIRONMENT = "dev";
    const conf = await t.call("POST", `${base}/publications/${pub!.id}/confirm`, ADMIN, {});
    expect(conf.status, JSON.stringify(conf.body)).toBe(200);
    t.env.ENVIRONMENT = "production";
    const res = await publishDue(t.db, t.env);
    expect(res, JSON.stringify(res)).toHaveLength(1);
    expect(res[0]!.status).toBe("merging");
    let [row] = await t.db.select().from(publications).where(eq(publications.id, pub!.id));
    expect(row!.status).toBe("merging");
    expect(row!.externalUrl).toBe("https://github.com/acme/site/pull/7");

    await websiteMergeDue(t.db, t.env);
    [row] = await t.db.select().from(publications).where(eq(publications.id, pub!.id));
    expect(row!.status).toBe("sent");
    expect(row!.externalUrl).toBe("https://freeui.dev/blog/hello-freeui");
    const [dd] = await t.db.select().from(drafts).where(eq(drafts.id, d!.id));
    expect(dd!.status).toBe("published");
    const lg = await t.db.select().from(logs).where(eq(logs.projectId, p.id));
    expect(JSON.stringify(lg)).not.toContain("ghp_secret");
  });

  it("a failed check marks the publication failed with a task", async () => {
    const t = makeTestApp();
    t.env.MASTER_KEY = KEY;
    const p = await project(t);
    await t.call("PUT", `/api/projects/${p.id}/connections/website`, ADMIN, { params: PARAMS, credentials: { token: "ghp_secret" } });
    const [d] = await t.db.insert(drafts).values({ projectId: p.id, channel: "website", type: "article", title: "T", sentences: [], status: "scheduled" }).returning();
    const [pub] = await t.db.insert(publications).values({ projectId: p.id, draftId: d!.id, channel: "website", status: "merging", externalId: "7:t" }).returning();
    t.env.ENVIRONMENT = "production";
    vi.stubGlobal("fetch", fakeGitHub({ checks: "failure" }).impl);
    await websiteMergeDue(t.db, t.env);
    const [row] = await t.db.select().from(publications).where(eq(publications.id, pub!.id));
    expect(row!.status).toBe("failed");
    const ts = await t.db.select().from(tasks).where(eq(tasks.projectId, p.id));
    expect(ts.some((x) => x.type === "publish_failed" && x.relatedId === pub!.id)).toBe(true);
    // The connection itself stays as is.
    expect((await t.db.select().from(connections).where(eq(connections.projectId, p.id))).length).toBe(1);
  });
});
