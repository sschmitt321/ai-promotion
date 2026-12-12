/**
 * DeepSeek through its OpenAI-compatible Chat Completions API (https://api.deepseek.com).
 * DeepSeek's JSON Output mode guarantees JSON but not a schema, so the reply is
 * validated with zod and the model gets one retry with the validation error.
 */
import { z } from "zod";
import { ModelCallError, type ModelClient, type ParseRequest, type ParseResult } from "./model";

const BASE_URL = "https://api.deepseek.com";

type ChatResponse = {
  model: string;
  choices: { message: { content: string | null }; finish_reason: string }[];
  usage?: { prompt_tokens: number; completion_tokens: number };
};

export class DeepSeekModelClient implements ModelClient {
  constructor(
    private apiKey: string,
    // Workers throw "Illegal invocation" when the global fetch is called as a method, so wrap it.
    private fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async parse<T extends z.ZodType>(req: ParseRequest<T>): Promise<ParseResult<z.infer<T>>> {
    const schema = JSON.stringify(z.toJSONSchema(req.schema));
    const system = `${req.system}\n\nReply with one json object only, matching this JSON Schema:\n${schema}`;
    const messages: { role: string; content: string }[] = [
      { role: "system", content: system },
      { role: "user", content: req.user },
    ];
    let inputTokens = 0;
    let outputTokens = 0;
    let model = req.model;
    let lastError = "";
    // Low effort runs without thinking; otherwise thinking stays on at the mapped effort.
    let thinking = (req.effort ?? "medium") !== "low";

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.fetchImpl(`${BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: req.model,
          messages,
          response_format: { type: "json_object" },
          max_tokens: 16000,
          thinking: { type: thinking ? "enabled" : "disabled" },
          ...(thinking ? { reasoning_effort: req.effort === "high" ? "high" : "low" } : {}),
          ...(!thinking && req.temperature !== undefined ? { temperature: req.temperature } : {}),
        }),
      });
      if (!res.ok) throw new ModelCallError(`DeepSeek ${res.status}: ${(await res.text()).slice(0, 300)}`, { model, inputTokens, outputTokens });
      const data = (await res.json()) as ChatResponse;
      model = data.model ?? model;
      inputTokens += data.usage?.prompt_tokens ?? 0;
      outputTokens += data.usage?.completion_tokens ?? 0;
      const choice = data.choices[0];
      if (choice?.finish_reason === "length") throw new ModelCallError("model output was cut off (max_tokens)", { model, inputTokens, outputTokens });
      const content = choice?.message.content?.trim() ?? "";

      if (!content) {
        // JSON mode blanks invalid output; try again without thinking.
        lastError = "empty reply";
        thinking = false;
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        lastError = "reply was not valid JSON";
        messages.push({ role: "assistant", content }, { role: "user", content: `That was not valid json. Reply again with one json object matching the schema.` });
        continue;
      }
      const checked = req.schema.safeParse(parsed);
      if (checked.success) return { output: checked.data, model, inputTokens, outputTokens };
      lastError = z.prettifyError(checked.error);
      messages.push(
        { role: "assistant", content },
        { role: "user", content: `The json did not match the schema:\n${lastError}\nReply again with one corrected json object.` },
      );
    }
    throw new ModelCallError(`model output did not match the schema: ${lastError}`, { model, inputTokens, outputTokens });
  }
}

export type WebAnswer = { answer: string; sources: { title: string; url: string | null; cited: boolean }[]; model: string; inputTokens: number; outputTokens: number };
type WebSource = { title?: string; url?: string };
type WebResponse = {
  model: string;
  choices: {
    message: {
      content: string | null;
      annotations?: { type: string; url?: string; title?: string }[];
      server_tool_calls?: { calls?: { sources?: WebSource[] }[] }[];
    };
    finish_reason: string;
  }[];
  usage?: { prompt_tokens: number; completion_tokens: number };
};

export const WEB_MODEL = "deepseek-flash";

/**
 * H-4: ask a plain question with DeepSeek's server-side web search, the way a user would
 * (https://api-docs.deepseek.com/guides/web_tools). Web tools need deepseek-flash and plain
 * text output. Cited URLs come from annotations; searched pages from server_tool_calls.
 */
export async function deepseekWebAnswer(apiKey: string, question: string, fetchImpl: typeof fetch = (i, init) => fetch(i, init)): Promise<WebAnswer> {
  const res = await fetchImpl(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: WEB_MODEL,
      messages: [{ role: "user", content: question }],
      tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }],
      thinking: { type: "disabled" },
      max_tokens: 4000,
    }),
  });
  if (!res.ok) throw new ModelCallError(`DeepSeek ${res.status}: ${(await res.text()).slice(0, 300)}`, { model: WEB_MODEL, inputTokens: 0, outputTokens: 0 });
  const data = (await res.json()) as WebResponse;
  const spent = { model: data.model ?? WEB_MODEL, inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 };
  const msg = data.choices[0]?.message;
  const answer = msg?.content?.trim() ?? "";
  if (!answer) throw new ModelCallError("empty answer", spent);
  const seen = new Map<string, { title: string; url: string | null; cited: boolean }>();
  for (const a of msg?.annotations ?? []) if (a.type === "url_citation" && a.url && !seen.has(a.url)) seen.set(a.url, { title: a.title ?? a.url, url: a.url, cited: true });
  // Pages it searched but did not cite are kept after the cited ones.
  for (const step of msg?.server_tool_calls ?? []) for (const c of step.calls ?? []) for (const s of c.sources ?? []) if (s.url && !seen.has(s.url)) seen.set(s.url, { title: s.title ?? s.url, url: s.url, cited: false });
  return { answer, sources: [...seen.values()], ...spent };
}
