import { z } from "zod";
import { askDecisionModel, buildDecisionRequest, heuristicDecision, triagePatchSchema, triageSchema, type Decision, type DecisionModel, type DecisionSpec } from "./decision.ts";

/**
 * `model` (the default) lets the decision model keep a day out of the brain when it holds only small talk;
 * `heuristic` skips days that only bots or apps wrote; `all` keeps every day that has a readable message.
 */
export const CHAT_TRIAGE_MODES = ["model", "heuristic", "all"] as const;

/** What the owner wants done with the chat days of one Teams integration. Stored in `config.chat`; the default asks the decision model. A migration switched existing Teams rows to it. */
export const chatPolicySchema = z.object({ triage: triageSchema(CHAT_TRIAGE_MODES, "model") });
export const chatPolicyPatchSchema = z.object({ triage: triagePatchSchema(CHAT_TRIAGE_MODES).optional() });
export type ChatPolicy = z.infer<typeof chatPolicySchema>;
export type ChatPolicyPatch = z.infer<typeof chatPolicyPatchSchema>;

export const DEFAULT_CHAT_POLICY: ChatPolicy = chatPolicySchema.parse({});

/** Reads `config.chat`, which may be absent or hold a partial policy. Never throws: a broken value falls back to the default. */
export function readChatPolicy(config: Record<string, unknown>): ChatPolicy {
  const parsed = chatPolicySchema.safeParse(config.chat ?? {});
  return parsed.success ? parsed.data : DEFAULT_CHAT_POLICY;
}

export function applyChatPolicyPatch(current: ChatPolicy, patch: ChatPolicyPatch): ChatPolicy {
  return chatPolicySchema.parse({ triage: { ...current.triage, ...patch.triage } });
}

export const CHAT_CATEGORIES = ["action_required", "decision_or_update", "meeting", "document", "notification", "small_talk", "personal"] as const;
export type ChatCategory = (typeof CHAT_CATEGORIES)[number];
export type ChatDecision = Decision<ChatCategory>;

export const CHAT_SPEC: DecisionSpec<ChatCategory> = {
  subject: "chat",
  keepQuestion: "Should this day of chat be saved to the owner's work memory?",
  keep: {
    true: "Requests, decisions, commitments, deadlines, facts, plans, or shared documents the owner may need to recall later, even if surrounded by small talk",
    false: "Small talk, greetings, jokes, reactions, casual chatter, and automated bot notices with nothing the owner needs to recall",
  },
  categoryQuestion: "What is this day of chat mostly about?",
  categories: {
    action_required: "Someone asks the owner to do, answer, approve, or decide something",
    decision_or_update: "A decision was made, or a project or status update from people the owner works with",
    meeting: "Scheduling, agenda, or notes for a meeting or call",
    document: "Sent mainly to share a document, file, or link",
    notification: "Automated notices from a bot, app, or system",
    small_talk: "Greetings, jokes, casual chatter, or reactions with no request, decision, fact, or plan",
    personal: "A personal exchange with a real person that needs no action",
  },
};

export interface ChatTriageInput {
  chat: string;
  chatType: string | null;
  participants: string[];
  day: string;
  /** Messages written by a person rather than a bot or app. */
  humanMessages: number;
  transcript: string;
}

const HALF_CHARS = 3000;

/** A long day is judged by how it starts and how it ends. */
const excerpt = (text: string) => (text.length > 2 * HALF_CHARS ? `${text.slice(0, HALF_CHARS)}\n…\n${text.slice(-HALF_CHARS)}` : text);

const stateOf = (input: ChatTriageInput) => ({ ...input, transcript: excerpt(input.transcript) });

/** The `state` and `questions` sent to a Clef model. Pure, so the prompt can be tested. */
export const buildChatTriageRequest = (input: ChatTriageInput, policy: ChatPolicy) => buildDecisionRequest(CHAT_SPEC, stateOf(input), policy.triage);

/** Decides whether a chat day becomes a note. Without a model answer, a day that only bots wrote is dropped. */
export async function triageChat(input: ChatTriageInput, policy: ChatPolicy, ai: DecisionModel | undefined): Promise<ChatDecision> {
  const { mode } = policy.triage;
  if (mode === "all") return { keep: true, pKeep: 1, category: null, model: "all" };
  const fallback = heuristicDecision<ChatCategory>(input.humanMessages > 0);
  if (mode === "heuristic") return fallback;
  return askDecisionModel(CHAT_SPEC, stateOf(input), policy.triage, ai, fallback);
}
