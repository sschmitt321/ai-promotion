import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { oauthHeader } from "../src/adapters/x";
import { CheckerOutput } from "../src/agents/checker";
import type { ParseRequest } from "../src/agents/model";
import { WriterOutput } from "../src/agents/writer";
import { addUtm, xLength } from "../src/channels/registry";
import { decryptJson, encryptJson } from "../src/lib/crypto";
import { deferOverdueDrafts } from "../src/services/drafts";
import { expireDueFacts } from "../src/services/facts";
import { publishDue } from "../src/services/publications";
import { ADMIN, ScriptedModel, makeTestApp } from "./helpers";

const ALICE = "alice@example.com";

type Writer = z.infer<typeof WriterOutput>;
const S = (text: string, facts: string[] = [], needsFact = facts.length > 0) => ({ text, facts, needsFact, newParagraph: false });

/** Writer replies come from a queue; the checker marks nothing unless told to. */
function model(writes: Writer[], checker: (user: string) => z.infer<typeof CheckerOutput> = () => ({ sentences: [] })) {
  return new ScriptedModel((req: ParseRequest<z.ZodType>) => {
    if (req.schema === WriterOutput) {
      const next = writes.shift();
      if (!next) throw new Error("no writer reply queued");
      return next;
    }
    if (req.schema === CheckerOutput) return checker(req.user);
    throw new Error("unexpected schema");
  });
}

async function setup(m: ScriptedModel, status: "trial" | "running" = "running") {
  const t = makeTestApp({ model: m });
  const p = (await t.call("POST", "/api/projects", ADMIN, { name: "StableFlow", domain: "stableflow.ai", contentLanguage: "en" })).body;
  await t.call("POST", `/api/projects/${p.id}/members`, ADMIN, { email: ALICE });
  const f1 = (await t.call("POST", `/api/projects/${p.id}/facts`, ALICE, { statement: "StableFlow supports USDC on Base", verify: true })).body;
  const f2 = (await t.call("POST", `/api/projects/${p.id}/facts`, ALICE, { statement: "Fees are 0.1%", verify: true })).body;
  await t.call("POST", `/api/projects/${p.id}/status`, ADMIN, { status: "trial" });
  if (status === "running") await t.call("POST", `/api/projects/${p.id}/status`, ADMIN, { status: "running" });
  const base = `/api/projects/${p.id}`;
  const topic = (await t.call("POST", `${base}/topics`, ALICE, { title: "USDC on Base is live" })).body;
  return { ...t, p, base, topic, f1, f2 };
}

describe("topics", () => {
  it("needs approval before a draft can be written", async () => {
    const t = await setup(model([]));
    expect(t.topic.status).toBe("candidate");
    const early = await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" });
    expect(early.status).toBe(409);
    const ok = await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    expect(ok.body.status).toBe("approved");
  });

  it("rejects a channel that does not take the draft type", async () => {
    const t = await setup(model([]));
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const r = await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "article" });
    expect(r.status).toBe(400);
  });
});

describe("draft review", () => {
  it("maps fact refs, blocks approval on a missing citation, and approves after an edit", async () => {
    const m = model(
      [{ title: null, sentences: [S("USDC on Base is live.", ["F-1"]), S("Fees are only 0.05%.", [], true), S("Try it today.")], missingFacts: ["Fee for Base transfers"] }],
    );
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
    expect(d.status).toBe("in_review");
    expect(d.sentences[0].factIds).toEqual([t.f1.id]);
    expect(d.checks.issues.map((i: { kind: string }) => i.kind)).toEqual(["missing_citation"]);

    const todo = (await t.call("GET", `${t.base}/todo`, ALICE)).body;
    expect(todo.reviewDrafts).toHaveLength(1);
    expect(todo.openTasks.some((x: { title: string }) => x.title === "Fee for Base transfers")).toBe(true);

    expect((await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, {})).status).toBe(409);

    const sentences = [d.sentences[0], { text: "Fees are 0.1%.", factIds: [t.f2.id], needsFact: true }, d.sentences[2]];
    const edited = (await t.call("PATCH", `${t.base}/drafts/${d.id}`, ALICE, { sentences })).body;
    expect(edited.version).toBe(2);
    expect(edited.checks.issues).toEqual([]);

    const ap = await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, {});
    expect(ap.status).toBe(200);
    expect(ap.body.draft.status).toBe("scheduled");
    expect(ap.body.publication.body).toBe("USDC on Base is live. Fees are 0.1%. Try it today.");
    const approvals = t.raw.prepare("select action from approvals where target_id = ?").all(d.id) as { action: string }[];
    expect(approvals.map((a) => a.action)).toEqual(["approve_with_edits"]);
    const topic = (await t.call("GET", `${t.base}/topics`, ALICE)).body[0];
    expect(topic.status).toBe("done");
  });

  it("flags banned phrases from the checker and over-long X posts", async () => {
    const long = "x".repeat(290);
    const m = model([{ title: null, sentences: [S("Guaranteed returns with USDC.", ["F-1"]), S(long)], missingFacts: [] }], () => ({
      sentences: [{ index: 0, needsFact: true, bannedRule: "guaranteed returns", drift: false, driftReason: null }],
    }));
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
    const kinds = d.checks.issues.map((i: { kind: string }) => i.kind).sort();
    expect(kinds).toEqual(["banned_phrase", "channel_rule"]);
  });

  it("drops references to unknown facts and marks the sentence", async () => {
    const m = model([{ title: null, sentences: [S("Supports 40 chains.", ["F-99"])], missingFacts: [] }]);
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
    expect(d.sentences[0]).toMatchObject({ factIds: [], needsFact: true });
    expect(d.checks.issues[0].kind).toBe("missing_citation");
  });

  it("rewrites a returned draft as a new version with the reason in the prompt", async () => {
    const m = model([
      { title: null, sentences: [S("USDC on Base!!!", ["F-1"])], missingFacts: [] },
      { title: null, sentences: [S("USDC now works on Base.", ["F-1"])], missingFacts: [] },
    ]);
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
    const r = (await t.call("POST", `${t.base}/drafts/${d.id}/return`, ALICE, { reason: "Too hyped, calm it down" })).body;
    expect(r.version).toBe(2);
    expect(r.status).toBe("in_review");
    expect(r.sentences[0].text).toBe("USDC now works on Base.");
    const writerCalls = m.calls.filter((c) => c.schema === WriterOutput);
    expect(writerCalls[1]!.user).toContain("Too hyped, calm it down");
    const detail = (await t.call("GET", `${t.base}/drafts/${d.id}`, ALICE)).body;
    expect(detail.versions).toHaveLength(2);
    const ap = await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, {});
    expect(ap.status).toBe(200);
    const approvals = t.raw.prepare("select action from approvals where target_id = ? order by created_at").all(d.id) as { action: string }[];
    expect(approvals.map((a) => a.action)).toEqual(["return", "approve"]);
  });

  it("moves drafts unreviewed a day after their planned time to the next day (A-3)", async () => {
    const m = model([{ title: null, sentences: [S("Hello.")], missingFacts: [] }]);
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const at = Date.now() - 30 * 3600_000;
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post", scheduledAt: at })).body;
    const moved = await deferOverdueDrafts(t.db);
    expect(moved).toEqual([d.id]);
    const after = (await t.call("GET", `${t.base}/drafts/${d.id}`, ALICE)).body;
    expect(after.status).toBe("deferred");
    expect(after.scheduledAt).toBeGreaterThan(Date.now());
  });
});

async function approvedX(status: "trial" | "running" = "running") {
  const m = model([{ title: null, sentences: [S("USDC is live on Base: https://stableflow.ai/base", ["F-1"])], missingFacts: [] }]);
  const t = await setup(m, status);
  await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
  const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
  const ap = (await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, { scheduledAt: Date.now() - 1000 })).body;
  return { ...t, draft: d, pub: ap.publication };
}

describe("publishing", () => {
  it("adds UTM to project links and sends due posts through the dry-run adapter", async () => {
    const t = await approvedX();
    expect(t.pub.body).toContain("utm_source=x");
    const res = await publishDue(t.db, t.env);
    expect(res).toEqual([{ id: t.pub.id, status: "sent" }]);
    const pub = (await t.call("GET", `${t.base}/publications/${t.pub.id}`, ALICE)).body;
    expect(pub.status).toBe("sent");
    expect(pub.externalUrl).toMatch(/^dry-run:/);
    expect((await t.call("GET", `${t.base}/drafts/${t.draft.id}`, ALICE)).body.status).toBe("published");
  });

  it("waits for a person to confirm each post in trial (P-5)", async () => {
    const t = await approvedX("trial");
    expect(await publishDue(t.db, t.env)).toEqual([]);
    await t.call("POST", `${t.base}/publications/${t.pub.id}/confirm`, ALICE);
    expect((await publishDue(t.db, t.env))[0]!.status).toBe("sent");
  });

  it("sends nothing while the project is paused (P-7)", async () => {
    const t = await approvedX();
    await t.call("POST", `/api/projects/${t.p.id}/status`, ADMIN, { status: "paused" });
    expect(await publishDue(t.db, t.env)).toEqual([]);
  });

  it("blocks a post whose cited fact stopped being verified (F-5)", async () => {
    const t = await approvedX();
    await t.call("POST", `${t.base}/facts/${t.f1.id}/invalidate`, ALICE, { reason: "Base support paused" });
    const res = await publishDue(t.db, t.env);
    expect(res[0]!.status).toBe("blocked");
    const d = (await t.call("GET", `${t.base}/drafts/${t.draft.id}`, ALICE)).body;
    expect(d.status).toBe("in_review");
    expect(d.checks.issues[0].kind).toBe("invalid_citation");
  });

  it("blocks approval when a cited fact expired after the last check", async () => {
    const m = model([{ title: null, sentences: [S("Fees are 0.1%.", ["F-2"])], missingFacts: [] }]);
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
    t.raw.prepare("update facts set expires_at = ? where id = ?").run(Date.now() - 1, t.f2.id);
    await expireDueFacts(t.db);
    const ap = await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, {});
    expect(ap.status).toBe(409);
  });

  it("hands manual channels over as a pack and records the link (R-3, R-4)", async () => {
    const m = model([{ title: "We added USDC on Base", sentences: [S("USDC now settles on Base.", ["F-1"]), S("I work on StableFlow.")], missingFacts: [] }]);
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const noSub = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "reddit", type: "discussion" })).body;
    expect(noSub.checks.issues.map((i: { message: string }) => i.message)).toContain("Choose a target subreddit");
    const d = (await t.call("PATCH", `${t.base}/drafts/${noSub.id}`, ALICE, { meta: { subreddit: "r/stablecoins" } })).body;
    expect(d.checks.issues).toEqual([]);
    const ap = (await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, {})).body;
    expect(ap.draft.status).toBe("awaiting_manual");
    expect(await publishDue(t.db, t.env)).toEqual([]);
    const pack = (await t.call("GET", `${t.base}/publications/${ap.publication.id}/pack`, ALICE)).body;
    expect(pack).toMatchObject({ channel: "reddit", title: "We added USDC on Base", target: { subreddit: "r/stablecoins" } });
    expect((await t.call("GET", `${t.base}/todo`, ALICE)).body.manualPosts).toHaveLength(1);
    const sent = (await t.call("POST", `${t.base}/publications/${ap.publication.id}/link`, ALICE, { url: "https://reddit.com/r/stablecoins/comments/abc" })).body;
    expect(sent.status).toBe("sent");
  });

  it("withdraws a sent post", async () => {
    const t = await approvedX();
    await publishDue(t.db, t.env);
    const w = (await t.call("POST", `${t.base}/publications/${t.pub.id}/withdraw`, ALICE, { reason: "typo", deleteRemote: true })).body;
    expect(w.status).toBe("withdrawn");
  });
});

describe("connections", () => {
  it("stores credentials encrypted, never returns them, and is admin-only", async () => {
    const t = await setup(model([]));
    t.env.MASTER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const creds = { apiKey: "k", apiSecret: "s", accessToken: "t", accessSecret: "a" };
    expect((await t.call("PUT", `${t.base}/connections/x`, ALICE, { credentials: creds })).status).toBe(403);
    expect((await t.call("PUT", `${t.base}/connections/x`, ADMIN, { credentials: creds })).status).toBe(200);
    const list = await t.call("GET", `${t.base}/connections`, ALICE);
    expect(JSON.stringify(list.body)).not.toContain('"apiSecret":"s"');
    const stored = t.raw.prepare("select encrypted_credentials as c from connections").get() as { c: string };
    expect(stored.c.startsWith("v1.")).toBe(true);
    expect(stored.c).not.toContain("apiSecret");
    const logs = t.raw.prepare("select input_summary from logs").all() as { input_summary: string | null }[];
    expect(JSON.stringify(logs)).not.toContain('"s"');
  });
});

describe("helpers", () => {
  it("round-trips AES-GCM encryption", async () => {
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
    const enc = await encryptJson(key, { a: 1 });
    expect(enc.startsWith("v1.")).toBe(true);
    expect(await decryptJson(key, enc)).toEqual({ a: 1 });
  });

  it("signs OAuth 1.0a like X's documented example", async () => {
    const h = await oauthHeader(
      {
        apiKey: "xvz1evFS4wEEPTGEFPHBog",
        apiSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
        accessToken: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
        accessSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
      },
      "POST",
      "https://api.twitter.com/1.1/statuses/update.json?include_entities=true",
      { nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg", timestamp: "1318622958", formParams: { status: "Hello Ladies + Gentlemen, a signed OAuth request!" } },
    );
    expect(h).toContain(`oauth_signature="${encodeURIComponent("hCtSmYh+iHYCEqBWrE7C7hYmtUk=")}"`);
  });

  it("counts X length and tags links", () => {
    expect(xLength("你好 https://example.com/very/long/path")).toBe(4 + 1 + 23);
    expect(addUtm("see https://stableflow.ai/x and https://other.com", "stableflow.ai", "x")).toBe(
      "see https://stableflow.ai/x?utm_source=x&utm_medium=social and https://other.com",
    );
  });
});

describe("missing facts", () => {
  it("does not open the same missing-fact task twice", async () => {
    const reply = { title: null, sentences: [S("Hello.")], missingFacts: ["Fee on Base", "fee on base "] };
    const t = await setup(model([reply, { ...reply }]));
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" });
    await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" });
    expect((await t.call("GET", `${t.base}/todo`, ALICE)).body.openTasks).toHaveLength(1);
  });
});

describe("checker sees cited facts", () => {
  it("warns about a sentence that drifts from the fact it cites, without blocking approval", async () => {
    const m = model([{ title: null, sentences: [S("You pay only 0.1% in fees.", ["F-2"])], missingFacts: [] }], (user) => ({
      sentences: user.includes("F-2: Fees are 0.1%") && user.includes("(cites F-2)") ? [{ index: 0, needsFact: true, bannedRule: null, drift: true, driftReason: "Says all fees; the fact is about one fee" }] : [],
    }));
    const t = await setup(m);
    await t.call("POST", `${t.base}/topics/${t.topic.id}/decision`, ALICE, { decision: "approve" });
    const d = (await t.call("POST", `${t.base}/topics/${t.topic.id}/drafts`, ALICE, { channel: "x", type: "short_post" })).body;
    expect(d.checks.issues).toEqual([{ kind: "fact_mismatch", sentence: 0, message: "Says all fees; the fact is about one fee" }]);
    expect((await t.call("POST", `${t.base}/drafts/${d.id}/approve`, ALICE, {})).status).toBe(200);
  });
});

describe("fact import", () => {
  it("does not duplicate facts when the same material is imported twice", async () => {
    const splitter = new ScriptedModel(() => ({ facts: [{ statement: "Quillnote exports to PDF.", category: "product", sourceUrl: null }, { statement: "quillnote exports to pdf", category: "product", sourceUrl: null }] }));
    const t = makeTestApp({ model: splitter });
    const p = (await t.call("POST", "/api/projects", ADMIN, { name: "Q" })).body;
    expect((await t.call("POST", `/api/projects/${p.id}/facts/import`, ADMIN, { text: "x" })).body).toHaveLength(1);
    expect((await t.call("POST", `/api/projects/${p.id}/facts/import`, ADMIN, { text: "x" })).body).toHaveLength(0);
  });
});
