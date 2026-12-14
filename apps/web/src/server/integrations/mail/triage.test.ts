import { describe, expect, it, vi } from "vitest";
import { mailPolicySchema } from "./policy.ts";
import { buildTriageRequest, mapTriageResult, triageMail, type TriageInput } from "./triage.ts";

const input: TriageInput = {
  from: "Ann <ann@example.com>",
  to: "me@example.com",
  subject: "Q3 plan",
  date: "2026-12-01T00:00:00.000Z",
  automatedHeuristic: false,
  attachmentNames: ["plan.pdf"],
  body: "x".repeat(9000),
};
const modelPolicy = mailPolicySchema.parse({ triage: { mode: "model", instructions: "Keep mail about hiring.", threshold: 0.6 } });
const answer = (keep: unknown, choice: unknown = "meeting") => ({ model: "clef-flash", answers: { keep: { type: "noul", noul: keep }, category: { choice, confidence: 0.9, probabilities: {} } } });

describe("buildTriageRequest", () => {
  it("sends the mail as state, cuts the body at 6000 characters, and carries the owner's words", () => {
    const request = buildTriageRequest(input, modelPolicy);
    expect(request.model).toBe("clef-flash");
    expect(request.state.body).toHaveLength(6000);
    expect(request.state.attachmentNames).toEqual(["plan.pdf"]);
    expect(request.questions.keep.type).toBe("noul");
    expect(request.questions.keep.instructions).toContain("Keep mail about hiring.");
    expect(Object.keys(request.questions.category.criteria)).toHaveLength(9);
  });
});

describe("mapTriageResult", () => {
  it("keeps a mail at or above the threshold and records the category", () => {
    expect(mapTriageResult(answer(0.6), modelPolicy)).toEqual({ keep: true, pKeep: 0.6, category: "meeting", model: "clef-flash" });
    expect(mapTriageResult(answer(0.59), modelPolicy).keep).toBe(false);
  });

  it("treats an unknown category as none instead of failing", () => {
    expect(mapTriageResult(answer(0.9, "invented"), modelPolicy).category).toBeNull();
  });

  it.each([null, {}, { answers: {} }, answer("0.9"), answer(1.2), answer(Number.NaN)])("rejects an unusable response %#", (bad) => {
    expect(() => mapTriageResult(bad, modelPolicy)).toThrow();
  });
});

describe("triageMail", () => {
  it("uses the heuristic and never calls the model in heuristic mode", async () => {
    const run = vi.fn();
    expect((await triageMail({ ...input, automatedHeuristic: true }, mailPolicySchema.parse({}), { run })).keep).toBe(false);
    expect((await triageMail(input, mailPolicySchema.parse({}), { run })).keep).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("asks the policy's model through the Cloudflare model id", async () => {
    const run = vi.fn().mockResolvedValue(answer(0.8, "action_required"));
    const policy = mailPolicySchema.parse({ triage: { mode: "model", model: "clef-2" } });
    expect(await triageMail(input, policy, { run })).toMatchObject({ keep: true, category: "action_required", model: "clef-2" });
    expect(run.mock.calls[0]![0]).toBe("@cf/cloudflare/clef-2");
  });

  it.each([
    ["a thrown error", () => Promise.reject(new Error("503"))],
    ["a malformed answer", () => Promise.resolve({ answers: { keep: "yes" } })],
  ])("falls back to the heuristic on %s", async (_label, run) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await triageMail({ ...input, automatedHeuristic: true }, modelPolicy, { run })).toEqual({ keep: false, pKeep: 0, category: null, model: "heuristic" });
    expect(await triageMail(input, modelPolicy, { run })).toMatchObject({ keep: true, model: "heuristic" });
  });

  it("falls back when there is no AI binding", async () => {
    expect((await triageMail(input, modelPolicy, undefined)).model).toBe("heuristic");
  });
});
