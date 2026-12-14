import { describe, expect, it } from "vitest";
import { DEFAULT_MAIL_POLICY, mailPolicySchema, readMailPolicy } from "./policy.ts";

describe("MailPolicy", () => {
  it("fills every default from an empty value", () => {
    expect(mailPolicySchema.parse({})).toEqual({
      triage: { mode: "heuristic", model: "clef-flash", instructions: "", threshold: 0.5 },
      attachments: true,
    });
    expect(DEFAULT_MAIL_POLICY).toEqual(mailPolicySchema.parse({}));
  });

  it("keeps what the owner set and fills the rest", () => {
    const policy = mailPolicySchema.parse({ triage: { mode: "model", instructions: "  Keep anything from Ann.  " }, attachments: false });
    expect(policy.triage).toEqual({ mode: "model", model: "clef-flash", instructions: "Keep anything from Ann.", threshold: 0.5 });
    expect(policy.attachments).toBe(false);
  });

  it.each([{ triage: { threshold: 1.5 } }, { triage: { model: "clef-mini" } }, { triage: { instructions: "x".repeat(2001) } }, { triage: { mode: "llm" } }])(
    "rejects %j",
    (bad) => {
      expect(mailPolicySchema.safeParse(bad).success).toBe(false);
    },
  );

  it("reads a config that has no policy, or a broken one, as the default", () => {
    expect(readMailPolicy({ host: "imap.example.com" })).toEqual(DEFAULT_MAIL_POLICY);
    expect(readMailPolicy({ mail: { triage: { threshold: "high" } } })).toEqual(DEFAULT_MAIL_POLICY);
    expect(readMailPolicy({ mail: { triage: { mode: "model" } } }).triage.mode).toBe("model");
  });
});
