import { describe, expect, it } from "vitest";
import { SplitFactsSchema } from "../src/agents/factSplitter";
import { ADMIN, makeTestApp, ScriptedModel } from "./helpers";

const ALICE = "alice@example.com";

async function setup() {
  const model = new ScriptedModel((req) => (req.schema === SplitFactsSchema ? { facts: [{ statement: "freeui ships a data table", category: "product", sourceUrl: null }] } : {}));
  const t = makeTestApp({ model });
  const p1 = (await t.call("POST", "/api/projects", ADMIN, { name: "freeui", contentLanguage: "en" })).body;
  const p2 = (await t.call("POST", "/api/projects", ADMIN, { name: "StableFlow", contentLanguage: "en" })).body;
  await t.call("POST", `/api/projects/${p1.id}/members`, ADMIN, { email: ALICE });
  async function token(user: string, body: Record<string, unknown>) {
    const r = await t.call("POST", "/api/tokens", user, body);
    expect(r.status).toBe(201);
    return r.body as { id: string; token: string; prefix: string };
  }
  async function rpc(token: string | null, body: unknown) {
    const res = await t.app.request("/mcp", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }, t.env);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
    const r = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const res = r.body.result ?? r.body.error;
    return { ...res, data: res?.content && !res.isError ? JSON.parse(res.content[0].text) : null, text: res?.content?.[0]?.text as string };
  }
  return { ...t, p1, p2, token, rpc, tool };
}

describe("personal access tokens", () => {
  it("are shown once, hashed, listed without the secret and revocable", async () => {
    const t = await setup();
    const tk = await t.token(ADMIN, { name: "Claude Desktop" });
    expect(tk.token).toMatch(/^aip_[A-Za-z0-9_-]{40,}$/);
    const list = (await t.call("GET", "/api/tokens", ADMIN)).body;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(tk.token);
    expect(JSON.stringify(t.raw.prepare("select * from api_tokens").all())).not.toContain(tk.token);
    expect(JSON.stringify(t.raw.prepare("select * from logs").all())).not.toContain(tk.token);

    // The token works on the REST API too, but cannot manage tokens.
    const viaToken = await t.app.request("/api/tokens", { headers: { authorization: `Bearer ${tk.token}` } }, t.env);
    expect(viaToken.status).toBe(403);
    expect((await t.call("DELETE", `/api/tokens/${tk.id}`, ALICE)).status).toBe(404);
    expect((await t.call("DELETE", `/api/tokens/${tk.id}`, ADMIN)).status).toBe(200);
    expect((await t.rpc(tk.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });

  it("cannot be scoped to a project its owner can't open", async () => {
    const t = await setup();
    expect((await t.call("POST", "/api/tokens", ALICE, { name: "x", projectIds: [t.p2.id] })).status).toBe(403);
  });
});

describe("MCP endpoint", () => {
  it("rejects requests without a token", async () => {
    const t = await setup();
    const r = await t.rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(r.status).toBe(401);
    expect((await t.rpc("aip_not_a_real_token_aaaaaaaaaaaa", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });

  it("initializes, lists tools and hides approval tools by default", async () => {
    const t = await setup();
    const tk = await t.token(ADMIN, { name: "agent" });
    const init = await t.rpc(tk.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect(init.body.result.capabilities.tools).toBeTruthy();
    expect((await t.rpc(tk.token, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const tools = (await t.rpc(tk.token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).body.result.tools as { name: string; inputSchema: { type: string } }[];
    const names = tools.map((x) => x.name);
    expect(names).toContain("import_material");
    expect(names).toContain("write_draft");
    expect(names).not.toContain("approve_draft");
    expect(names).not.toContain("verify_fact");
    expect(tools.every((x) => x.inputSchema.type === "object")).toBe(true);

    const approver = await t.token(ADMIN, { name: "trusted", allowApprovals: true });
    const all = (await t.rpc(approver.token, { jsonrpc: "2.0", id: 3, method: "tools/list" })).body.result.tools.map((x: { name: string }) => x.name);
    expect(all).toContain("approve_draft");
  });

  it("runs the flow: projects, material to facts, topics; approvals stay with people", async () => {
    const t = await setup();
    const tk = await t.token(ADMIN, { name: "agent", projectIds: [t.p1.id] });
    const projects = await t.tool(tk.token, "list_projects");
    expect(projects.data.map((p: { name: string }) => p.name)).toEqual(["freeui"]);

    const facts = await t.tool(tk.token, "import_material", { project_id: t.p1.id, text: "freeui ships a data table." });
    expect(facts.isError).toBe(false);
    expect(facts.data[0].status).toBe("pending");

    const added = await t.tool(tk.token, "add_fact", { project_id: t.p1.id, statement: "freeui is free" });
    expect(added.data.status).toBe("pending");
    // Verifying through a create call is an approval too.
    const sneaky = await t.app.request(`/api/projects/${t.p1.id}/facts`, { method: "POST", headers: { authorization: `Bearer ${tk.token}`, "content-type": "application/json" }, body: JSON.stringify({ statement: "x", verify: true }) }, t.env);
    expect(sneaky.status).toBe(403);
    const verifyRest = await t.app.request(`/api/projects/${t.p1.id}/facts/${added.data.id}/verify`, { method: "POST", headers: { authorization: `Bearer ${tk.token}` } }, t.env);
    expect(verifyRest.status).toBe(403);
    expect((await t.tool(tk.token, "verify_fact", { project_id: t.p1.id, fact_id: added.data.id })).code).toBe(-32602);

    const topic = await t.tool(tk.token, "create_topic", { project_id: t.p1.id, title: "Why a copy-paste registry", angle: "Own your components" });
    expect(topic.data.status).toBe("candidate");
    const todo = await t.tool(tk.token, "get_todo", { project_id: t.p1.id });
    expect(todo.data.candidateTopics).toHaveLength(1);
    expect(todo.data.pendingFacts.length).toBe(2);

    // Scope: the other project is out of reach.
    const other = await t.tool(tk.token, "list_facts", { project_id: t.p2.id });
    expect(other.isError).toBe(true);
    expect(other.text).toMatch(/403/);
    // People-only settings stay out of reach even for an admin's token.
    const patch = await t.app.request(`/api/projects/${t.p1.id}`, { method: "PATCH", headers: { authorization: `Bearer ${tk.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "x" }) }, t.env);
    expect(patch.status).toBe(403);
    // Bad arguments come back as a tool error, not a crash.
    expect((await t.tool(tk.token, "create_topic", { project_id: t.p1.id })).isError).toBe(true);
  });

  it("a token with approvals can verify and decide", async () => {
    const t = await setup();
    const tk = await t.token(ADMIN, { name: "trusted", allowApprovals: true });
    const f = await t.tool(tk.token, "add_fact", { project_id: t.p1.id, statement: "freeui is free" });
    const v = await t.tool(tk.token, "verify_fact", { project_id: t.p1.id, fact_id: f.data.id });
    expect(v.data.status).toBe("verified");
    const topic = await t.tool(tk.token, "create_topic", { project_id: t.p1.id, title: "T" });
    const d = await t.tool(tk.token, "decide_topic", { project_id: t.p1.id, topic_id: topic.data.id, decision: "approve" });
    expect(d.data.status).toBe("approved");
  });

  it("an approver's token sees only their projects", async () => {
    const t = await setup();
    const tk = await t.token(ALICE, { name: "alice agent" });
    expect((await t.tool(tk.token, "list_projects")).data.map((p: { name: string }) => p.name)).toEqual(["freeui"]);
  });
});
