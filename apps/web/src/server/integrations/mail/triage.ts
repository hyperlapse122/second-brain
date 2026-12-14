import { askDecisionModel, buildDecisionRequest, heuristicDecision, mapDecisionResult, type Decision, type DecisionModel, type DecisionSpec } from "../decision.ts";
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

export type MailDecision = Decision<MailCategory>;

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

export const MAIL_SPEC: DecisionSpec<MailCategory> = {
  subject: "mail",
  keepQuestion: "Should this email be saved to the owner's work memory?",
  keep: {
    true: "Contains information the owner may need to recall later: decisions, requests, commitments, facts, documents, or messages from real people",
    false: "Newsletters, marketing, routine notifications, receipts of no consequence, spam, and anything with no lasting value",
  },
  categoryQuestion: "What kind of email is this?",
  categories: {
    action_required: "Someone asks the owner to do, answer, approve, or decide something",
    decision_or_update: "A decision was made, or a project or status update from people the owner works with",
    meeting: "An invitation, agenda, schedule change, or notes for a meeting",
    document: "Sent mainly to share a document, file, or report",
    transaction: "An invoice, receipt, order, payment, or contract",
    notification: "An automated notice from a service or system",
    newsletter: "A newsletter, digest, marketing, or promotion",
    personal: "A personal message from a real person that needs no action",
    spam: "Unsolicited, phishing, or junk",
  },
};

/** The `state` and `questions` sent to a Clef model. Pure, so the prompt can be tested. */
export const buildTriageRequest = (input: TriageInput, policy: MailPolicy) =>
  buildDecisionRequest(MAIL_SPEC, { ...input, body: input.body.slice(0, BODY_CHARS) }, policy.triage);

export const mapTriageResult = (response: unknown, policy: MailPolicy): MailDecision => mapDecisionResult(MAIL_SPEC, response, policy.triage);

/** Decides whether a mail is worth a note. The automated-mail heuristic decides when the model cannot. */
export async function triageMail(input: TriageInput, policy: MailPolicy, ai: DecisionModel | undefined): Promise<MailDecision> {
  const fallback = heuristicDecision<MailCategory>(!input.automatedHeuristic);
  if (policy.triage.mode !== "model") return fallback;
  return askDecisionModel(MAIL_SPEC, { ...input, body: input.body.slice(0, BODY_CHARS) }, policy.triage, ai, fallback);
}
