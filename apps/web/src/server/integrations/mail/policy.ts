import { z } from "zod";

export const TRIAGE_MODES = ["heuristic", "model"] as const;
/** Workers AI Clef decision models, cheapest first. */
export const TRIAGE_MODELS = ["clef-flash", "clef", "clef-2"] as const;

/**
 * What the owner wants done with the mail of one IMAP or Microsoft 365 integration. Stored in `config.mail` and
 * filled with defaults at parse, so a row that predates it behaves as before: the automated-mail heuristic skips
 * bulk mail, and attachments are read.
 */
export const mailPolicySchema = z.object({
  triage: z
    .object({
      /** `heuristic` skips mail that looks automated; `model` lets the decision model decide. */
      mode: z.enum(TRIAGE_MODES).default("heuristic"),
      model: z.enum(TRIAGE_MODELS).default("clef-flash"),
      /** The owner's words on what mail is worth keeping. */
      instructions: z.string().trim().max(2000).default(""),
      /** Keep a mail when the model's probability that it is worth keeping reaches this. */
      threshold: z.number().min(0).max(1).default(0.5),
    })
    .prefault({}),
  attachments: z.boolean().default(true),
});

export type MailPolicy = z.infer<typeof mailPolicySchema>;
export type MailPolicyInput = z.input<typeof mailPolicySchema>;

export const DEFAULT_MAIL_POLICY: MailPolicy = mailPolicySchema.parse({});

/** Reads `config.mail`, which may be absent or hold a partial policy. Never throws: a broken value falls back to the default. */
export function readMailPolicy(config: Record<string, unknown>): MailPolicy {
  const parsed = mailPolicySchema.safeParse(config.mail ?? {});
  return parsed.success ? parsed.data : DEFAULT_MAIL_POLICY;
}
