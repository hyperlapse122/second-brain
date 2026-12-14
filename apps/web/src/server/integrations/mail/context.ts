import { chat } from "@tanstack/ai";
import { env } from "cloudflare:workers";
import { fastModel, hasLlm } from "../../ai/llm.ts";
import type { MipResolver } from "./mip.ts";
import { openMip } from "./mip-binding.ts";
import type { MailContext } from "./pipeline.ts";
import type { MailPolicy } from "./policy.ts";
import { SUMMARY_INPUT_CHARS, SUMMARY_SPECS, type MailSummarizer, type SummaryKind } from "./summary.ts";

/** Resolves the decryptor at most once per sync, and only when a protected mail or file turns up. */
function once(resolve: MipResolver): MipResolver {
  let opened: ReturnType<MipResolver> | undefined;
  return () => (opened ??= resolve());
}

const SUMMARY_BUDGET_MS = 20_000;

/** The fast model writes the summary. Undefined when this deployment has no LLM key. */
export function llmSummarizer(kind: SummaryKind): MailSummarizer | undefined {
  if (!hasLlm()) return undefined;
  const { prompt, titleLabel, tag } = SUMMARY_SPECS[kind];
  return async ({ subject, original }) => {
    // A hung model would hold up every integration after this one in the cron's sequential run.
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(new Error(`The ${kind} summary took longer than ${SUMMARY_BUDGET_MS / 1000}s`)), SUMMARY_BUDGET_MS);
    const result = await chat({
      adapter: await fastModel(),
      threadId: `${kind}-summary:${crypto.randomUUID()}`,
      stream: false,
      systemPrompts: [prompt],
      messages: [{ role: "user", content: `${titleLabel}: ${subject}\n\n<${tag}>\n${original.slice(0, SUMMARY_INPUT_CHARS)}\n</${tag}>` }],
      abortController: budget,
    }).finally(() => clearTimeout(timer));
    return result.text;
  };
}

/** What the shared mail pipeline needs for one integration's sync. */
export function mailContext(workspaceId: string, policy: MailPolicy): MailContext {
  return { policy, ai: env.AI, mip: once(() => openMip(workspaceId)), summarize: llmSummarizer("mail") };
}

/** The Workers AI binding the decision models run on. */
export const decisionModel = () => env.AI;
