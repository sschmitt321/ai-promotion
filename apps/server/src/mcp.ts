/**
 * MCP server (Streamable HTTP, stateless JSON responses) so local agents such as Claude
 * Desktop or Claude Code can work in the system with a personal access token.
 *
 * Every tool is a thin call to the same /api routes the web app uses, with the caller's
 * token, so permissions, validation, logging and budget rules are exactly the same.
 * Approval tools are listed only for tokens that allow approvals.
 */
import { z } from "zod";
import { userFromToken } from "./auth";
import type { Db } from "./db/client";
import { DRAFT_TYPE, FACT_STATUS, LIST_ITEM_TYPE, SIGNAL_STATUS, TOPIC_SOURCE, TOPIC_STATUS } from "./db/schema";
import type { Env } from "./env";

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "ai-promotion", version: "1.0.0" };

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
type Tool = {
  name: string;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  readOnly?: boolean;
  approval?: boolean;
  run: (a: any, call: Call) => ReturnType<Call>;
};

const pid = z.string().describe("Project id, from list_projects");
const P = (a: { project_id: string }) => `/api/projects/${encodeURIComponent(a.project_id)}`;
const q = (o: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();
  return s ? `?${s}` : "";
};
const id = (s: string) => encodeURIComponent(s);
const Sentence = z.object({
  text: z.string().describe("One sentence"),
  factIds: z.array(z.string()).describe("Ids of verified facts this sentence relies on; [] if none"),
  needsFact: z.boolean().describe("true if the sentence states a checkable claim"),
  para: z.boolean().optional().describe("true if this sentence starts a new paragraph"),
});

export const TOOLS: Tool[] = [
  // ---------- projects and overview ----------
  { name: "list_projects", description: "List the projects you can work on, with status and domain.", input: z.object({}), readOnly: true, run: (_, call) => call("GET", "/api/projects") },
  { name: "get_project", description: "One project's settings: content mix, score weights, metric cards and this month's budget.", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", P(a)) },
  {
    name: "get_todo",
    description: "What needs attention in a project now: facts waiting for verification, candidate topics, drafts in review, open tasks and manual posts.",
    input: z.object({ project_id: pid }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/todo`),
  },
  { name: "list_channels", description: "Publishing channels, whether each posts automatically or as a manual pack, and the draft types each accepts.", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/channels`) },

  // ---------- facts ----------
  {
    name: "list_facts",
    description: "The project's fact library. Drafts may only cite verified facts.",
    input: z.object({ project_id: pid, status: z.enum(FACT_STATUS).optional() }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/facts${q({ status: a.status })}`),
  },
  {
    name: "add_fact",
    description: "Add one fact. It starts as pending; a person verifies it in the web app (or use verify_fact if your token allows approvals).",
    input: z.object({ project_id: pid, statement: z.string().min(1).max(2000), category: z.string().max(50).optional(), source_url: z.url().optional() }),
    run: (a, call) => call("POST", `${P(a)}/facts`, { statement: a.statement, category: a.category ?? null, sourceUrl: a.source_url ?? null }),
  },
  {
    name: "import_material",
    description: "Paste product docs, a FAQ, release notes or any material; it is split into pending facts for a person to verify.",
    input: z.object({ project_id: pid, text: z.string().min(1).describe("The material, as plain text or Markdown") }),
    run: (a, call) => call("POST", `${P(a)}/facts/import`, { text: a.text }),
  },
  { name: "verify_fact", description: "Mark a pending fact as verified.", input: z.object({ project_id: pid, fact_id: z.string() }), approval: true, run: (a, call) => call("POST", `${P(a)}/facts/${id(a.fact_id)}/verify`) },

  // ---------- lists and signals ----------
  {
    name: "list_list_items",
    description: "Keywords, questions (used by the AI citation test), banned phrases and off-limits topics.",
    input: z.object({ project_id: pid, type: z.enum(LIST_ITEM_TYPE).optional() }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/lists${q({ type: a.type })}`),
  },
  {
    name: "add_list_item",
    description: "Add a keyword, a question, a banned phrase or an off-limits topic.",
    input: z.object({ project_id: pid, type: z.enum(LIST_ITEM_TYPE), content: z.string().min(1).max(500) }),
    run: (a, call) => call("POST", `${P(a)}/lists`, { type: a.type, content: a.content }),
  },
  {
    name: "list_signals",
    description: "Recent signals from the input sources (GitHub, HN, DefiLlama, Search Console, support).",
    input: z.object({ project_id: pid, status: z.enum(SIGNAL_STATUS).optional(), source: z.string().optional() }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/signals${q({ status: a.status, source: a.source })}`),
  },
  {
    name: "import_support_log",
    description: "Paste support conversations; they are grouped into frequent questions (personal data removed) and become signals for topics.",
    input: z.object({ project_id: pid, text: z.string().min(1) }),
    run: (a, call) => call("POST", `${P(a)}/signals/support`, { text: a.text }),
  },

  // ---------- topics ----------
  {
    name: "list_topics",
    description: "The topic pool with scores, sources and status.",
    input: z.object({ project_id: pid, status: z.enum(TOPIC_STATUS).optional() }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/topics${q({ status: a.status })}`),
  },
  {
    name: "create_topic",
    description: "Propose a topic. It enters the pool as a candidate for a person to approve.",
    input: z.object({
      project_id: pid,
      title: z.string().min(1).max(300),
      source_category: z.enum(TOPIC_SOURCE).default("internal"),
      angle: z.string().max(1000).optional().describe("The angle or key point"),
      content_type: z.string().max(50).optional(),
      target_metric: z.string().max(100).optional(),
      evidence_urls: z.array(z.url()).max(20).optional(),
    }),
    run: (a, call) =>
      call("POST", `${P(a)}/topics`, {
        title: a.title,
        sourceCategory: a.source_category,
        angle: a.angle ?? null,
        contentType: a.content_type ?? null,
        targetMetric: a.target_metric ?? null,
        evidenceUrls: a.evidence_urls,
      }),
  },
  { name: "plan_topics", description: "Run the planner now: it turns recent signals into scored candidate topics.", input: z.object({ project_id: pid }), run: (a, call) => call("POST", `${P(a)}/topics/plan`) },
  {
    name: "decide_topic",
    description: "Approve or reject a candidate topic.",
    input: z.object({ project_id: pid, topic_id: z.string(), decision: z.enum(["approve", "reject"]), reason: z.string().optional() }),
    approval: true,
    run: (a, call) => call("POST", `${P(a)}/topics/${id(a.topic_id)}/decision`, { decision: a.decision, reason: a.reason }),
  },

  // ---------- drafts ----------
  {
    name: "write_draft",
    description: "Have the writer draft an approved topic for one channel. The draft cites verified facts only and is checked before review.",
    input: z.object({
      project_id: pid,
      topic_id: z.string(),
      channel: z.string().describe("Channel id from list_channels, e.g. x, reddit, hn, website"),
      type: z.enum(DRAFT_TYPE),
      meta: z.record(z.string(), z.string()).optional().describe("Channel details, e.g. {subreddit: 'ethdev'}"),
    }),
    run: (a, call) => call("POST", `${P(a)}/topics/${id(a.topic_id)}/drafts`, { channel: a.channel, type: a.type, meta: a.meta ?? null }),
  },
  {
    name: "list_drafts",
    description: "Drafts, optionally filtered by status (comma-separated), e.g. in_review,deferred.",
    input: z.object({ project_id: pid, status: z.string().optional() }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/drafts${q({ status: a.status })}`),
  },
  { name: "get_draft", description: "One draft with its sentences, cited facts, check results and versions.", input: z.object({ project_id: pid, draft_id: z.string() }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/drafts/${id(a.draft_id)}`) },
  {
    name: "edit_draft",
    description: "Replace a draft's title or sentences. Every sentence that states a claim must cite verified fact ids. The draft is re-checked.",
    input: z.object({ project_id: pid, draft_id: z.string(), title: z.string().optional(), sentences: z.array(Sentence).min(1).optional() }),
    run: (a, call) => call("PATCH", `${P(a)}/drafts/${id(a.draft_id)}`, { title: a.title, sentences: a.sentences }),
  },
  {
    name: "approve_draft",
    description: "Approve a draft for publishing (blocked while any check fails).",
    input: z.object({ project_id: pid, draft_id: z.string(), scheduled_at: z.number().int().positive().optional().describe("Unix ms") }),
    approval: true,
    run: (a, call) => call("POST", `${P(a)}/drafts/${id(a.draft_id)}/approve`, { scheduledAt: a.scheduled_at ?? null }),
  },
  {
    name: "return_draft",
    description: "Send a draft back to the writer with a reason.",
    input: z.object({ project_id: pid, draft_id: z.string(), reason: z.string().min(1).max(2000) }),
    approval: true,
    run: (a, call) => call("POST", `${P(a)}/drafts/${id(a.draft_id)}/return`, { reason: a.reason }),
  },

  // ---------- publishing ----------
  { name: "list_publications", description: "Scheduled, sent and failed publications.", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/publications`) },
  {
    name: "get_manual_pack",
    description: "The posting pack for a manual channel (Reddit, HN, website without a repo): exact text, target and tips.",
    input: z.object({ project_id: pid, publication_id: z.string() }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/publications/${id(a.publication_id)}/pack`),
  },
  {
    name: "confirm_publication",
    description: "Confirm a scheduled publication (needed for every post while the project is in trial).",
    input: z.object({ project_id: pid, publication_id: z.string() }),
    approval: true,
    run: (a, call) => call("POST", `${P(a)}/publications/${id(a.publication_id)}/confirm`),
  },

  // ---------- results ----------
  {
    name: "get_results",
    description: "Results: business metric cards, per-post numbers, and breakdowns by topic source, draft type and channel.",
    input: z.object({ project_id: pid, days: z.number().int().min(7).max(365).default(90) }),
    readOnly: true,
    run: (a, call) => call("GET", `${P(a)}/results?days=${a.days}`),
  },
  { name: "list_reports", description: "Weekly reports, newest first.", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/reports`) },
  { name: "generate_report", description: "Write this week's report now.", input: z.object({ project_id: pid }), run: (a, call) => call("POST", `${P(a)}/reports/generate`) },
  { name: "get_site_health", description: "Latest site checks (crawlability, robots, sitemap, llms.txt, structured data, canonical).", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/health`) },
  { name: "get_citations", description: "Latest AI citation test: how DeepSeek answers the project's questions and what it gets wrong.", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/citations`) },

  // ---------- launch kits (posts are copied and sent by a person) ----------
  { name: "list_launch_kits", description: "Launch kits: launch material and the copy-ready Show HN, X and Reddit posts made from it, each with a prefilled submit link.", input: z.object({ project_id: pid }), readOnly: true, run: (a, call) => call("GET", `${P(a)}/launch-kits`) },
  {
    name: "create_launch_kit",
    description: "Create a launch kit from material (text, links, media file names) and the platforms to write for. Then call generate_launch_posts. Nothing is posted automatically.",
    input: z.object({
      project_id: pid,
      name: z.string(),
      url: z.string().nullish().describe("Main URL the posts link to"),
      material: z.string().optional().describe("Launch material: README, notes, feature list"),
      links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
      media: z.array(z.object({ name: z.string(), note: z.string().nullish() })).optional().describe("Video or image files the person will attach by hand"),
      platforms: z.object({ hn: z.boolean(), x: z.boolean(), subreddits: z.array(z.string()) }),
      notes: z.string().nullish().describe("Launch date, time windows, audience, emphasis"),
      language: z.string().optional(),
    }),
    run: ({ project_id, ...body }, call) => call("POST", `${P({ project_id })}/launch-kits`, body),
  },
  {
    name: "generate_launch_posts",
    description: "Write (or rewrite) a launch kit's posts and suggested schedule from its material.",
    input: z.object({ project_id: pid, kit_id: z.string(), instruction: z.string().nullish().describe("Optional direction for this run") }),
    run: (a, call) => call("POST", `${P(a)}/launch-kits/${id(a.kit_id)}/generate`, { instruction: a.instruction ?? null }),
  },
];

type RpcReq = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };
const ok = (rid: RpcReq["id"], result: unknown) => ({ jsonrpc: "2.0", id: rid ?? null, result });
const err = (rid: RpcReq["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: rid ?? null, error: { code, message } });

function toolList(allowApprovals: boolean) {
  return TOOLS.filter((t) => allowApprovals || !t.approval).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: "input" }),
    annotations: { readOnlyHint: !!t.readOnly, destructiveHint: false, openWorldHint: false },
  }));
}

/**
 * Handles POST /mcp. `api` runs a request through the app's own /api routes.
 * Returns null for a notification-only request (respond 202).
 */
export async function handleMcp(
  req: Request,
  env: Env,
  db: Db,
  api: (r: Request) => Promise<Response>,
): Promise<Response> {
  const user = await userFromToken(db, env, req.headers.get("authorization"));
  if (!user) {
    return new Response(JSON.stringify({ error: "a personal access token is required (Authorization: Bearer aip_...)" }), {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="ai-promotion"' },
    });
  }
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return Response.json(err(null, -32700, "parse error"), { status: 400 });
  }
  const origin = new URL(req.url).origin;
  const auth = req.headers.get("authorization")!;
  const call: Call = async (method, path, body) => {
    const r = await api(
      new Request(`${origin}${path}`, { method, headers: { authorization: auth, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    const text = await r.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    return { status: r.status, body: parsed };
  };

  const one = async (m: RpcReq) => {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return err(m?.id, -32600, "invalid request");
    const isNotification = m.id === undefined;
    switch (m.method) {
      case "initialize": {
        const asked = m.params?.protocolVersion;
        return ok(m.id, {
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "AI Promotion: facts, topics, drafts, publishing and results for each project. Start with list_projects and get_todo. Drafts may only cite verified facts. " +
            (user.token?.allowApprovals ? "This token may approve." : "Approving, verifying and publishing are left to people in the web app."),
        });
      }
      case "ping":
        return ok(m.id, {});
      case "tools/list":
        return ok(m.id, { tools: toolList(!!user.token?.allowApprovals) });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === m.params?.name);
        if (!tool || (tool.approval && !user.token?.allowApprovals)) return err(m.id, -32602, `unknown tool ${m.params?.name}`);
        const args = tool.input.safeParse(m.params?.arguments ?? {});
        if (!args.success) return ok(m.id, { content: [{ type: "text", text: `Invalid arguments: ${z.prettifyError(args.error)}` }], isError: true });
        const r = await tool.run(args.data, call);
        const failed = r.status >= 400;
        const text = failed ? `Error ${r.status}: ${(r.body as { error?: string })?.error ?? JSON.stringify(r.body)}` : JSON.stringify(r.body, null, 1);
        return ok(m.id, { content: [{ type: "text", text }], isError: failed });
      }
      default:
        if (isNotification) return null;
        return err(m.id, -32601, `method not found: ${m.method}`);
    }
  };

  const batch = Array.isArray(payload);
  const msgs = (batch ? payload : [payload]) as RpcReq[];
  const out = [];
  for (const m of msgs) {
    const r = await one(m);
    if (r && m?.id !== undefined) out.push(r);
  }
  if (out.length === 0) return new Response(null, { status: 202 });
  return Response.json(batch ? out : out[0]);
}
