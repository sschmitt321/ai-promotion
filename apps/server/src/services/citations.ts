/**
 * H-4 AI citation test, with DeepSeek only (decision 2026-12-12), using its server-side web
 * search so the answer is close to what a user of an AI search sees. Each question from the
 * project's list is asked without context; a second call checks the answer against verified
 * facts. Contradictions become "needs correction" tasks (H-5), linked to the fact, or to the
 * third-party page the answer cited when no fact matches.
 */
import { and, eq } from "drizzle-orm";
import type { WebAnswer } from "../agents/deepseek";
import { JUDGE_SYSTEM, JudgeOutput } from "../agents/monitor";
import { type AgentContext, runAgent } from "../agents/runner";
import { facts, monitorResults, tasks } from "../db/schema";
import { getProject } from "./projects";
import { enabledListItems } from "./signals";

export const PROVIDER = { id: "deepseek", label: "DeepSeek with web search" };
export type Ask = (question: string) => Promise<WebAnswer>;
const MAX_QUESTIONS = 20;

export async function runCitationTest(ctx: AgentContext, ask: Ask, trigger: string, now = Date.now()) {
  const project = await getProject(ctx.db, ctx.projectId);
  const questions = (await enabledListItems(ctx.db, ctx.projectId, "question")).slice(0, MAX_QUESTIONS);
  if (!questions.length) return { runId: null, asked: 0, mentioned: 0, corrections: 0 };
  const verified = await ctx.db.select().from(facts).where(and(eq(facts.projectId, ctx.projectId), eq(facts.status, "verified")));
  const factText = verified.sort((a, b) => a.seq - b.seq).map((f) => `F-${f.seq}: ${f.statement}`).join("\n");
  const factBySeq = new Map(verified.map((f) => [`F-${f.seq}`, f.id]));
  const runId = crypto.randomUUID();
  let mentioned = 0;
  let corrections = 0;
  for (const q of questions) {
    try {
      const answer = await runAgent(ctx, "monitor", `${trigger}: ask`, q.slice(0, 200), async () => {
        const r = await ask(q);
        return { result: r, outputIds: [], usedModel: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
      });
      const judged = await runAgent(ctx, "monitor", `${trigger}: check`, q.slice(0, 200), async (model) => {
        const user = [
          `Project: ${project.name}${project.domain ? ` (${project.domain})` : ""}`,
          `<facts>\n${factText || "(none)"}\n</facts>`,
          `<question>\n${q}\n</question>`,
          `<answer>\n${answer.answer}\n</answer>`,
        ].join("\n\n");
        const r = await ctx.model.parse({ model, system: JUDGE_SYSTEM, user, schema: JudgeOutput, effort: "medium" });
        return { result: r.output, outputIds: [], usedModel: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
      });
      const named = answer.answer.toLowerCase().includes(project.name.toLowerCase()) || (!!project.domain && answer.answer.toLowerCase().includes(project.domain.toLowerCase()));
      const isMentioned = judged.mentioned || named;
      const errors = isMentioned ? judged.errors : [];
      const host = (u: string | null) => {
        try {
          return u ? new URL(u).host.replace(/^www\./, "") : "";
        } catch {
          return "";
        }
      };
      const ours = (project.domain ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      const sources = answer.sources.slice(0, 15).map((s) => ({ ...s, ours: !!ours && (host(s.url) === ours || host(s.url).endsWith(`.${ours}`)) }));
      const thirdParty = sources.find((s) => s.cited && !s.ours && s.url)?.url;
      if (isMentioned) mentioned++;
      const status = !isMentioned ? "warn" : errors.length ? "fail" : "pass";
      const [row] = await ctx.db
        .insert(monitorResults)
        .values({
          projectId: ctx.projectId,
          kind: "citation_test",
          subject: q,
          status,
          summary: !isMentioned ? "Not mentioned" : errors.length ? `Mentioned, ${errors.length} wrong ${errors.length === 1 ? "statement" : "statements"}` : "Mentioned correctly",
          result: { runId, provider: PROVIDER.id, model: answer.model, answer: answer.answer.slice(0, 4000), sources, ourSiteCited: sources.some((s) => s.cited && s.ours), mentioned: isMentioned, accurate: isMentioned ? errors.length === 0 : null, errors },
          createdAt: now,
        })
        .returning();
      for (const e of errors) {
        corrections++;
        // H-5: link the task to the fact the answer contradicts, else the third-party page it cited.
        await ctx.db.insert(tasks).values({
          projectId: ctx.projectId,
          type: "correction",
          title: `AI answer is wrong: "${e.claim}". Facts say: ${e.correction}`.slice(0, 300),
          relatedId: (e.fact && factBySeq.get(e.fact)) || thirdParty || row!.id,
          createdAt: now,
          updatedAt: now,
        });
      }
    } catch (err) {
      await ctx.db.insert(monitorResults).values({ projectId: ctx.projectId, kind: "citation_test", subject: q, status: null, summary: `Not tested: ${(err as Error).message}`.slice(0, 500), result: { runId, provider: PROVIDER.id, error: true }, createdAt: now });
    }
  }
  return { runId, asked: questions.length, mentioned, corrections };
}
