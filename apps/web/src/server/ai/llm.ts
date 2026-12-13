import { env } from "cloudflare:workers";

const FAST_MODEL = "claude-haiku-5-5";
const SMART_MODEL = "claude-sonnet-5-5";

export function hasLlm(): boolean {
  return Boolean(env.ANTHROPIC_API_KEY);
}

export async function fastModel() {
  const { createAnthropicChat } = await import("@tanstack/ai-anthropic");
  return createAnthropicChat(FAST_MODEL, env.ANTHROPIC_API_KEY);
}

export async function smartModel() {
  const { createAnthropicChat } = await import("@tanstack/ai-anthropic");
  return createAnthropicChat(SMART_MODEL, env.ANTHROPIC_API_KEY);
}
