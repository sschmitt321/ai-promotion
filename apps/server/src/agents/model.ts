import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export type ParseRequest<T extends z.ZodType> = {
  model: string;
  system: string;
  /** Untrusted external text goes here; the system prompt tells the model to treat it as data (S-4). */
  user: string;
  schema: T;
  effort?: "low" | "medium" | "high";
  /** Honoured where the provider allows it (DeepSeek without thinking); ignored otherwise. */
  temperature?: number;
};

export type ParseResult<T> = {
  output: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
};

/** The only thing agents need from a model. Swappable in tests. */
export interface ModelClient {
  parse<T extends z.ZodType>(req: ParseRequest<T>): Promise<ParseResult<z.infer<T>>>;
}

/** A model call failed or returned unusable output; shown to the user as a 502 with its message. */
export class ModelCallError extends Error {
  /** Tokens already spent before the call failed, so the budget still sees them. */
  constructor(
    message: string,
    public spent?: { model: string; inputTokens: number; outputTokens: number },
  ) {
    super(message);
  }
}
export class ModelRefusedError extends ModelCallError {}

export class AnthropicModelClient implements ModelClient {
  private client: Anthropic;
  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async parse<T extends z.ZodType>(req: ParseRequest<T>): Promise<ParseResult<z.infer<T>>> {
    const res = await this.client.beta.messages.parse({
      model: req.model,
      max_tokens: 16000,
      system: req.system,
      messages: [{ role: "user", content: req.user }],
      // Re-run on a fallback model if the primary model declines (opt-in server-side fallback).
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: req.effort ?? "medium", format: betaZodOutputFormat(req.schema) },
    });
    if (res.stop_reason === "refusal") throw new ModelRefusedError(res.stop_details?.explanation ?? "model refused");
    if (res.stop_reason === "max_tokens") throw new ModelCallError("model output was cut off (max_tokens)");
    if (res.parsed_output == null) throw new ModelCallError("model output did not match the schema");
    return {
      output: res.parsed_output as z.infer<T>,
      model: res.model,
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
    };
  }
}

/**
 * USD per million tokens (input, output), used to charge project budgets (P-9).
 * DeepSeek is charged at its peak-hour, cache-miss rate so budgets err on the safe side.
 */
const PRICES: Record<string, [number, number]> = {
  "deepseek-v4-pro": [1.32, 3.96],
  "deepseek-flash": [0.3, 1.2],
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const known = PRICES[model] ?? Object.entries(PRICES).find(([k]) => model.startsWith(k))?.[1];
  const [i, o] = known ?? (model.startsWith("deepseek") ? PRICES["deepseek-v4-pro"]! : PRICES["claude-opus-5-5"]!);
  return (inputTokens * i + outputTokens * o) / 1_000_000;
}

export const DEFAULT_MODEL = "deepseek-v4-pro";

export type ProviderKeys = { DEEPSEEK_API_KEY?: string; ANTHROPIC_API_KEY?: string };

export class MissingKeyError extends Error {}

/**
 * Picks the provider from the model id, so the default and every per-project,
 * per-agent override (projects.agent_config) can name either provider.
 */
export class ModelRouter implements ModelClient {
  constructor(
    private keys: ProviderKeys,
    private make: { deepseek: (key: string) => ModelClient; anthropic: (key: string) => ModelClient },
  ) {}

  async parse<T extends z.ZodType>(req: ParseRequest<T>): Promise<ParseResult<z.infer<T>>> {
    if (req.model.startsWith("claude-")) {
      if (!this.keys.ANTHROPIC_API_KEY) throw new MissingKeyError(`ANTHROPIC_API_KEY is not configured (model ${req.model})`);
      return this.make.anthropic(this.keys.ANTHROPIC_API_KEY).parse(req);
    }
    if (!this.keys.DEEPSEEK_API_KEY) throw new MissingKeyError(`DEEPSEEK_API_KEY is not configured (model ${req.model})`);
    return this.make.deepseek(this.keys.DEEPSEEK_API_KEY).parse(req);
  }
}
