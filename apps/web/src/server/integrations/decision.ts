import { z } from "zod";

export const DECISION_MODELS = ["clef-flash", "clef", "clef-2"] as const;
export type DecisionModelName = (typeof DECISION_MODELS)[number];

export interface TriageSettings<Mode extends string = string> {
  mode: Mode;
  model: DecisionModelName;
  instructions: string;
  threshold: number;
}

export interface DecisionSpec<C extends string> {
  subject: string;
  keepQuestion: string;
  keep: { true: string; false: string };
  categoryQuestion: string;
  categories: Record<C, string>;
}

export interface Decision<C extends string> {
  keep: boolean;
  pKeep: number;
  category: C | null;
  model: DecisionModelName | "heuristic" | "all";
}

export interface DecisionModel {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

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

/** Clef answers `answers.<id>.noul` with the probability of yes and `answers.<id>.choice` with the chosen option. */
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

export function triageSchema<const M extends readonly [string, ...string[]]>(modes: M, defaultMode: M[number]) {
  return z
    .object({
      mode: z.enum(modes).default(defaultMode),
      model: model.default("clef-flash"),
      instructions: instructions.default(""),
      threshold: threshold.default(0.5),
    })
    .prefault({});
}

export function triagePatchSchema<const M extends readonly [string, ...string[]]>(modes: M) {
  return z.object({ mode: z.enum(modes).optional(), model: model.optional(), instructions: instructions.optional(), threshold: threshold.optional() });
}
