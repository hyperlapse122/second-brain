import { z } from "zod";

export const TRIAGE_MODES = ["heuristic", "model"] as const;
/** Workers AI Clef decision models, cheapest first. */
export const TRIAGE_MODELS = ["clef-flash", "clef", "clef-2"] as const;

const mode = z.enum(TRIAGE_MODES);
const model = z.enum(TRIAGE_MODELS);
const instructions = z.string().trim().max(2000);
const threshold = z.number().min(0).max(1);

/**
 * What the owner wants done with the mail of one IMAP or Microsoft 365 integration. Stored in `config.mail` and
 * filled with defaults at parse, so a row that predates it behaves as before: the automated-mail heuristic skips
 * bulk mail, and attachments are read.
 */
export const mailPolicySchema = z.object({
  triage: z
    .object({
      /** `heuristic` skips mail that looks automated; `model` lets the decision model decide. */
      mode: mode.default("heuristic"),
      model: model.default("clef-flash"),
      /** The owner's words on what mail is worth keeping. */
      instructions: instructions.default(""),
      /** Keep a mail when the model's probability that it is worth keeping reaches this. */
      threshold: threshold.default(0.5),
    })
    .prefault({}),
  attachments: z.boolean().default(true),
});

/** A change to a policy: only what is named changes. */
export const mailPolicyPatchSchema = z.object({
  triage: z.object({ mode: mode.optional(), model: model.optional(), instructions: instructions.optional(), threshold: threshold.optional() }).optional(),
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
