import { describe, expect, it } from "vitest";
import { CheckerOutput } from "../src/agents/checker";
import { DeepSeekModelClient } from "../src/agents/deepseek";
import { costUsd, MissingKeyError, ModelCallError, ModelRouter, type ModelClient } from "../src/agents/model";
import { WriterOutput } from "../src/agents/writer";
import { ADMIN, makeTestApp } from "./helpers";

type Body = { model: string; messages: { role: string; content: string }[]; response_format: { type: string }; thinking: { type: string }; reasoning_effort?: string };

function fakeFetch(replies: (string | null)[]) {
  const bodies: Body[] = [];
  const impl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    const content = replies.shift() ?? null;
    return new Response(
      JSON.stringify({ model: "deepseek-v4-pro", choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { impl, bodies };
}

const good = { sentences: [{ index: 0, needsFact: true, bannedRule: null, drift: false, driftReason: null }] };

describe("DeepSeek client", () => {
  it("asks for JSON output with the schema and validates the reply", async () => {
    const f = fakeFetch([JSON.stringify(good)]);
    const r = await new DeepSeekModelClient("k", f.impl).parse({ model: "deepseek-flash", system: "S", user: "U", schema: CheckerOutput, effort: "low" });
    expect(r.output).toEqual(good);
    expect(r).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    const b = f.bodies[0]!;
    expect(b.response_format).toEqual({ type: "json_object" });
    expect(b.thinking).toEqual({ type: "disabled" });
    expect((b as Body & { temperature?: number }).temperature).toBeUndefined();
    expect(b.messages[0]!.content).toContain("json");
    expect(b.messages[0]!.content).toContain('"bannedRule"');
  });

  it("sends temperature only without thinking", async () => {
    const f = fakeFetch([JSON.stringify(good)]);
    await new DeepSeekModelClient("k", f.impl).parse({ model: "deepseek-flash", system: "S", user: "U", schema: CheckerOutput, effort: "low", temperature: 0 });
    expect((f.bodies[0] as Body & { temperature?: number }).temperature).toBe(0);
  });

  it("thinks at higher effort", async () => {
    const f = fakeFetch([JSON.stringify({ title: null, sentences: [], missingFacts: [] })]);
    await new DeepSeekModelClient("k", f.impl).parse({ model: "deepseek-v4-pro", system: "S", user: "U", schema: WriterOutput, effort: "high" });
    expect(f.bodies[0]).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "high" });
  });

  it("retries once with the validation error, then succeeds", async () => {
    const f = fakeFetch([JSON.stringify({ sentences: [{ index: "zero" }] }), JSON.stringify(good)]);
    const r = await new DeepSeekModelClient("k", f.impl).parse({ model: "deepseek-flash", system: "S", user: "U", schema: CheckerOutput });
    expect(r.output).toEqual(good);
    expect(r.inputTokens).toBe(200);
    expect(f.bodies[1]!.messages.at(-1)!.content).toContain("did not match the schema");
  });

  it("retries a blank reply without thinking, and gives up after two tries", async () => {
    const f = fakeFetch(["   ", null]);
    await expect(new DeepSeekModelClient("k", f.impl).parse({ model: "deepseek-v4-pro", system: "S", user: "U", schema: CheckerOutput })).rejects.toBeInstanceOf(ModelCallError);
    expect(f.bodies.map((b) => b.thinking.type)).toEqual(["enabled", "disabled"]);
  });
});

describe("model routing", () => {
  const stub = (name: string): ModelClient => ({ parse: async (req) => ({ output: name as never, model: req.model, inputTokens: 0, outputTokens: 0 }) });

  it("routes by model id and reports a missing key", async () => {
    const r = new ModelRouter({ DEEPSEEK_API_KEY: "d" }, { deepseek: () => stub("ds"), anthropic: () => stub("cl") });
    const req = { system: "", user: "", schema: CheckerOutput };
    expect((await r.parse({ ...req, model: "deepseek-v4-pro" })).output).toBe("ds");
    await expect(r.parse({ ...req, model: "claude-opus-5-5" })).rejects.toBeInstanceOf(MissingKeyError);
  });

  it("prices DeepSeek models", () => {
    expect(costUsd("deepseek-v4-pro", 1_000_000, 1_000_000)).toBeCloseTo(5.28);
    expect(costUsd("deepseek-flash", 1_000_000, 0)).toBeCloseTo(0.3);
  });

  it("answers 400 when no key is configured", async () => {
    const t = makeTestApp();
    const p = (await t.call("POST", "/api/projects", ADMIN, { name: "x" })).body;
    const r = await t.call("POST", `/api/projects/${p.id}/facts/import`, ADMIN, { text: "hello" });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/DEEPSEEK_API_KEY/);
  });
});

describe("Workers compatibility and failure accounting", () => {
  it("calls the global fetch unbound (Workers reject fetch called as a method)", async () => {
    const original = globalThis.fetch;
    const client = new DeepSeekModelClient("k");
    let thisArg: unknown = "unset";
    globalThis.fetch = function (this: unknown) {
      thisArg = this;
      return Promise.resolve(new Response(JSON.stringify({ model: "m", choices: [{ message: { content: JSON.stringify(good) }, finish_reason: "stop" }] })));
    } as typeof fetch;
    try {
      await client.parse({ model: "deepseek-flash", system: "S", user: "U", schema: CheckerOutput });
    } finally {
      globalThis.fetch = original;
    }
    expect(thisArg).not.toBe(client);
  });

  it("logs a failed agent run and charges the tokens it spent", async () => {
    const failing: ModelClient = {
      parse: async () => {
        throw new ModelCallError("model output did not match the schema: x", { model: "deepseek-v4-pro", inputTokens: 1000, outputTokens: 0 });
      },
    };
    const t = makeTestApp({ model: failing });
    const p = (await t.call("POST", "/api/projects", ADMIN, { name: "x" })).body;
    const r = await t.call("POST", `/api/projects/${p.id}/facts/import`, ADMIN, { text: "hello" });
    expect(r.status).toBe(502);
    const log = t.raw.prepare("SELECT action, input_summary, cost_usd FROM logs WHERE type='agent_run'").get() as Record<string, unknown>;
    expect(log.action).toMatch(/failed$/);
    expect(log.input_summary).toMatch(/did not match/);
    expect(log.cost_usd).toBeCloseTo(0.00132);
  });
});
