import { z } from "zod";
import { triagePatchSchema, triageSchema } from "../decision.ts";

export const MAIL_TRIAGE_MODES = ["heuristic", "model"] as const;

/**
 * What the owner wants done with the mail of one IMAP or Microsoft 365 integration. Stored in `config.mail` and
 * filled with defaults at parse, so a row that predates it behaves as before: the automated-mail heuristic skips
 * bulk mail, and attachments are read.
 */
export const mailPolicySchema = z.object({
  /** `heuristic` skips mail that looks automated; `model` lets the decision model decide. */
  triage: triageSchema(MAIL_TRIAGE_MODES, "heuristic"),
  attachments: z.boolean().default(true),
});

/** A change to a policy: only what is named changes. */
export const mailPolicyPatchSchema = z.object({
  triage: triagePatchSchema(MAIL_TRIAGE_MODES).optional(),
  attachments: z.boolean().optional(),
});
export type MailPolicyPatch = z.infer<typeof mailPolicyPatchSchema>;

export type MailPolicy = z.infer<typeof mailPolicySchema>;
export type MailPolicyInput = z.input<typeof mailPolicySchema>;

export const DEFAULT_MAIL_POLICY: MailPolicy = mailPolicySchema.parse({});

/** Reads `config.mail`, which may be absent or hold a partial policy. Never throws: a broken value falls back to the default. */
export function readMailPolicy(config: Record<string, unknown>): MailPolicy {
  const parsed = mailPolicySchema.safeParse(config.mail ?? {});
  return parsed.success ? parsed.data : DEFAULT_MAIL_POLICY;
}

export function applyMailPolicyPatch(current: MailPolicy, patch: MailPolicyPatch): MailPolicy {
  return mailPolicySchema.parse({ triage: { ...current.triage, ...patch.triage }, attachments: patch.attachments ?? current.attachments });
}
