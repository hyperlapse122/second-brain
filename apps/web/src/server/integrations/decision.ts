import { z } from "zod";

/** Workers AI Clef decision models, cheapest first. */
export const DECISION_MODELS = ["clef-flash", "clef", "clef-2"] as const;
export type DecisionModelName = (typeof DECISION_MODELS)[number];

/** The model-facing part every triage policy shares. Only `mode` differs per source. */
export interface TriageSettings<Mode extends string = string> {
  mode: Mode;
  model: DecisionModelName;
  instructions: string;
  threshold: number;
}

/** What one source asks the model: its keep criteria and its own category set. */
export interface DecisionSpec<C extends string> {
  /** The thing judged, named in log lines: `mail`, `chat`. */
  subject: string;
  /** Lead-in to the keep question; the owner's words are appended. */
  keepQuestion: string;
  keep: { true: string; false: string };
  categoryQuestion: string;
  /** Key order is the category list. */
  categories: Record<C, string>;
}

/**
 * Whether one unit becomes a note. `category` is null when no model looked at it (heuristic mode, or the model
 * failed and the heuristic decided instead).
 */
export interface Decision<C extends string> {
  keep: boolean;
  pKeep: number;
  category: C | null;
  /** The decision model's name, `heuristic`, or `all` (returned by triageChat in all mode). */
  model: string;
}

/** The minimal slice of the Workers AI binding that a decision needs. */
export interface DecisionModel {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/** The `state` and `questions` sent to a Clef model. Pure, so the prompt can be tested. */
export function buildDecisionRequest<C extends string>(spec: DecisionSpec<C>, state: Record<string, unknown>, triage: TriageSettings) {
  const ownerWords = triage.instructions.trim();
  return {
    model: triage.model,
    state,
    questions: {
      keep: {
        type: "noul" as const,
        instructions: `${spec.keepQuestion}${ownerWords ? ` The owner says: ${ownerWords}` : ""}`,
        criteria: spec.keep,
      },
      category: {
        type: "choice" as const,
        instructions: spec.categoryQuestion,
        criteria: spec.categories,
      },
    },
  };
}

/**
 * Reads a Clef response: `answers.keep.noul` is the probability of true, and `answers.category.choice` names the
 * option (shape checked against the live `@cf/cloudflare/clef-flash`). Throws on anything else, so the caller falls
 * back to the heuristic instead of guessing.
 */
export function mapDecisionResult<C extends string>(spec: DecisionSpec<C>, response: unknown, triage: TriageSettings): Decision<C> {
  const answers = (response as { answers?: Record<string, unknown> } | null)?.answers;
  const pKeep = (answers?.keep as { noul?: unknown } | undefined)?.noul;
  if (typeof pKeep !== "number" || !Number.isFinite(pKeep) || pKeep < 0 || pKeep > 1) {
    throw new Error("The decision model returned no keep probability");
  }
  const choice = (answers?.category as { choice?: unknown } | undefined)?.choice;
  const category = (Object.keys(spec.categories) as C[]).find((c) => c === choice) ?? null;
  return { keep: pKeep >= triage.threshold, pKeep, category, model: triage.model };
}

export const heuristicDecision = <C extends string>(keep: boolean): Decision<C> => ({ keep, pKeep: keep ? 1 : 0, category: null, model: "heuristic" });

/**
 * Asks the model. A model that is unavailable or answers badly never drops anything and never fails the sync:
 * `fallback` decides instead. The caller decides whether the model is asked at all.
 */
export async function askDecisionModel<C extends string>(
  spec: DecisionSpec<C>,
  state: Record<string, unknown>,
  triage: TriageSettings,
  ai: DecisionModel | undefined,
  fallback: Decision<C>,
): Promise<Decision<C>> {
  if (!ai) return fallback;
  try {
    return mapDecisionResult(spec, await ai.run(`@cf/cloudflare/${triage.model}`, buildDecisionRequest(spec, state, triage)), triage);
  } catch (error) {
    console.error(`${spec.subject} triage failed; using the heuristic`, error instanceof Error ? error.message : error);
    return fallback;
  }
}

const model = z.enum(DECISION_MODELS);
const instructions = z.string().trim().max(2000);
const threshold = z.number().min(0).max(1);

/** `{ mode, model, instructions, threshold }` with defaults, so a row that predates the policy behaves as before. */
export function triageSchema<const M extends readonly [string, ...string[]]>(modes: M, defaultMode: M[number]) {
  return z
    .object({
      mode: z.enum(modes).default(defaultMode),
      model: model.default("clef-flash"),
      /** The owner's words on what is worth keeping. */
      instructions: instructions.default(""),
      /** Keep a unit when the model's probability that it is worth keeping reaches this. */
      threshold: threshold.default(0.5),
    })
    .prefault({});
}

/** A change to a triage setting: only what is named changes. */
export function triagePatchSchema<const M extends readonly [string, ...string[]]>(modes: M) {
  return z.object({ mode: z.enum(modes).optional(), model: model.optional(), instructions: instructions.optional(), threshold: threshold.optional() });
}
