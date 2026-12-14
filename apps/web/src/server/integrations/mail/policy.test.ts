import { describe, expect, it } from "vitest";
import { applyMailPolicyPatch, DEFAULT_MAIL_POLICY, mailPolicyPatchSchema, mailPolicySchema, readMailPolicy } from "./policy.ts";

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

describe("applyMailPolicyPatch", () => {
  it("changes only what the patch names", () => {
    const current = mailPolicySchema.parse({ triage: { mode: "model", instructions: "Keep hiring mail.", threshold: 0.7 } });
    expect(applyMailPolicyPatch(current, { triage: { model: "clef" } }).triage).toEqual({ mode: "model", model: "clef", instructions: "Keep hiring mail.", threshold: 0.7 });
    expect(applyMailPolicyPatch(current, { attachments: false })).toEqual({ ...current, attachments: false });
    expect(applyMailPolicyPatch(current, {})).toEqual(current);
  });

  it("rejects a bad value instead of ignoring it", () => {
    expect(mailPolicyPatchSchema.safeParse({ triage: { threshold: 2 } }).success).toBe(false);
    expect(mailPolicyPatchSchema.safeParse({ triage: { model: "clef-mini" } }).success).toBe(false);
  });
});
