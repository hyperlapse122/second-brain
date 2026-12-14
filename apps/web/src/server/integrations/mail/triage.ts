import type { MailPolicy } from "./policy.ts";

export const MAIL_CATEGORIES = [
  "action_required",
  "decision_or_update",
  "meeting",
  "document",
  "transaction",
  "notification",
  "newsletter",
  "personal",
  "spam",
] as const;
export type MailCategory = (typeof MAIL_CATEGORIES)[number];

/**
 * Whether one mail becomes a note. `category` is null when no model looked at it (heuristic mode, or the model
 * failed and the heuristic decided instead).
 */
export interface MailDecision {
  keep: boolean;
  pKeep: number;
  category: MailCategory | null;
  /** The decision model's name, or `heuristic`. */
  model: string;
}

export interface TriageInput {
  from: string;
  to: string;
  subject: string;
  date: string;
  automatedHeuristic: boolean;
  attachmentNames: string[];
  body: string;
}

const BODY_CHARS = 6000;

const CATEGORY_CRITERIA: Record<MailCategory, string> = {
  action_required: "Someone asks the owner to do, answer, approve, or decide something",
  decision_or_update: "A decision was made, or a project or status update from people the owner works with",
  meeting: "An invitation, agenda, schedule change, or notes for a meeting",
  document: "Sent mainly to share a document, file, or report",
  transaction: "An invoice, receipt, order, payment, or contract",
  notification: "An automated notice from a service or system",
  newsletter: "A newsletter, digest, marketing, or promotion",
  personal: "A personal message from a real person that needs no action",
  spam: "Unsolicited, phishing, or junk",
};

/** The `state` and `questions` sent to a Clef model. Pure, so the prompt can be tested. */
export function buildTriageRequest(input: TriageInput, policy: MailPolicy) {
  const ownerWords = policy.triage.instructions.trim();
  return {
    model: policy.triage.model,
    state: { ...input, body: input.body.slice(0, BODY_CHARS) },
    questions: {
      keep: {
        type: "noul" as const,
        instructions: `Should this email be saved to the owner's work memory?${ownerWords ? ` The owner says: ${ownerWords}` : ""}`,
        criteria: {
          true: "Contains information the owner may need to recall later: decisions, requests, commitments, facts, documents, or messages from real people",
          false: "Newsletters, marketing, routine notifications, receipts of no consequence, spam, and anything with no lasting value",
        },
      },
      category: {
        type: "choice" as const,
        instructions: "What kind of email is this?",
        criteria: CATEGORY_CRITERIA,
      },
    },
  };
}

const isCategory = (value: unknown): value is MailCategory => (MAIL_CATEGORIES as readonly unknown[]).includes(value);

/**
 * Reads a Clef response: `answers.keep.noul` is the probability of true, and `answers.category.choice` names the
 * option (shape checked against the live `@cf/cloudflare/clef-flash`). Throws on anything else, so the caller falls back to the heuristic instead of guessing.
 */
export function mapTriageResult(response: unknown, policy: MailPolicy): MailDecision {
  const answers = (response as { answers?: Record<string, unknown> } | null)?.answers;
  const pKeep = (answers?.keep as { noul?: unknown } | undefined)?.noul;
  if (typeof pKeep !== "number" || !Number.isFinite(pKeep) || pKeep < 0 || pKeep > 1) {
    throw new Error("The decision model returned no keep probability");
  }
  const choice = (answers?.category as { choice?: unknown } | undefined)?.choice;
  return {
    keep: pKeep >= policy.triage.threshold,
    pKeep,
    category: isCategory(choice) ? choice : null,
    model: policy.triage.model,
  };
}

export function heuristicDecision(automated: boolean): MailDecision {
  return { keep: !automated, pKeep: automated ? 0 : 1, category: null, model: "heuristic" };
}

/** The minimal slice of the Workers AI binding that triage needs. */
export interface DecisionModel {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/**
 * Decides whether a mail is worth a note. A model that is unavailable or answers badly never drops mail and never
 * fails the sync: the automated-mail heuristic decides instead.
 */
export async function triageMail(input: TriageInput, policy: MailPolicy, ai: DecisionModel | undefined): Promise<MailDecision> {
  const fallback = heuristicDecision(input.automatedHeuristic);
  if (policy.triage.mode !== "model" || !ai) return fallback;
  try {
    const response = await ai.run(`@cf/cloudflare/${policy.triage.model}`, buildTriageRequest(input, policy));
    return mapTriageResult(response, policy);
  } catch (error) {
    console.error("mail triage failed; using the heuristic", error instanceof Error ? error.message : error);
    return fallback;
  }
}
