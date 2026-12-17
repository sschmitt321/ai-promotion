import type { Db } from "../db/client";
import { usage } from "../db/schema";
import { writeLog } from "../services/audit";
import { budgetState } from "../services/budget";
import { getProject } from "../services/projects";
import { conflict } from "../lib/errors";
import { costUsd, DEFAULT_MODEL, ModelCallError, type ModelClient } from "./model";

export type AgentName = "collector" | "planner" | "writer" | "checker" | "monitor" | "fact_splitter" | "launch_writer";

export type AgentContext = {
  db: Db;
  model: ModelClient;
  projectId: string;
  defaultModel?: string;
};

/** Resolve the model for an agent: project override → environment default → built-in default. */
export async function modelFor(ctx: AgentContext, agent: AgentName): Promise<string> {
  const p = await getProject(ctx.db, ctx.projectId);
  return p.agentConfig?.[agent]?.model ?? ctx.defaultModel ?? DEFAULT_MODEL;
}

/**
 * Wraps one agent run: enforces the budget, charges usage, and writes the run log
 * (trigger, input summary, model, duration, cost, output record ids).
 */
export async function runAgent<T>(
  ctx: AgentContext,
  agent: AgentName,
  trigger: string,
  inputSummary: string,
  fn: (model: string) => Promise<{ result: T; outputIds: string[]; usedModel: string; inputTokens: number; outputTokens: number }>,
): Promise<T> {
  const budget = await budgetState(ctx.db, ctx.projectId);
  if (budget.exhausted) throw conflict("monthly budget exhausted; automatic generation is paused");
  const model = await modelFor(ctx, agent);
  const started = Date.now();
  let out: Awaited<ReturnType<typeof fn>>;
  try {
    out = await fn(model);
  } catch (e) {
    // Failed runs are logged too, and whatever they spent is charged (P-9).
    const spent = e instanceof ModelCallError ? e.spent : undefined;
    const cost = spent ? costUsd(spent.model, spent.inputTokens, spent.outputTokens) : 0;
    if (spent && cost > 0) {
      await ctx.db.insert(usage).values({
        projectId: ctx.projectId,
        category: "model",
        quantity: spent.inputTokens + spent.outputTokens,
        amountUsd: cost,
        note: `${agent}:${spent.model}:failed`,
      });
    }
    await writeLog(ctx.db, {
      projectId: ctx.projectId,
      type: "agent_run",
      actor: `agent:${agent}`,
      action: `${trigger} failed`,
      inputSummary: `${(e as Error).message}`.slice(0, 500),
      outputIds: [],
      model: spent?.model ?? model,
      durationMs: Date.now() - started,
      costUsd: cost,
    });
    throw e;
  }
  const cost = costUsd(out.usedModel, out.inputTokens, out.outputTokens);
  await ctx.db.insert(usage).values({
    projectId: ctx.projectId,
    category: "model",
    quantity: out.inputTokens + out.outputTokens,
    amountUsd: cost,
    note: `${agent}:${out.usedModel}`,
  });
  await writeLog(ctx.db, {
    projectId: ctx.projectId,
    type: "agent_run",
    actor: `agent:${agent}`,
    action: trigger,
    inputSummary: inputSummary.slice(0, 500),
    outputIds: out.outputIds,
    model: out.usedModel,
    durationMs: Date.now() - started,
    costUsd: cost,
  });
  return out.result;
}
