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

export class ModelRefusedError extends Error {}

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
    if (res.stop_reason === "max_tokens") throw new Error("model output was cut off (max_tokens)");
    if (res.parsed_output == null) throw new Error("model output did not match the schema");
    return {
      output: res.parsed_output as z.infer<T>,
      model: res.model,
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
    };
  }
}

/** USD per million tokens (input, output). Used to charge project budgets (P-9). */
const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const [i, o] = PRICES[model] ?? PRICES["claude-opus-5-5"]!;
  return (inputTokens * i + outputTokens * o) / 1_000_000;
}

export const DEFAULT_MODEL = "claude-opus-5-5";
