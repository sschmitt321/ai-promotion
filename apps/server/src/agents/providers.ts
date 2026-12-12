import { DeepSeekModelClient } from "./deepseek";
import { AnthropicModelClient, ModelRouter, type ProviderKeys } from "./model";

/** The model client for a request: DeepSeek by default, Claude when a model id starts with "claude-". */
export function modelClientFor(env: ProviderKeys) {
  return new ModelRouter(env, {
    deepseek: (key) => new DeepSeekModelClient(key),
    anthropic: (key) => new AnthropicModelClient(key),
  });
}
