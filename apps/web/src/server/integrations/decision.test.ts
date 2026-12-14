import { describe, expect, it, vi } from "vitest";
import { askDecisionModel, buildDecisionRequest, heuristicDecision, mapDecisionResult, triagePatchSchema, triageSchema, type DecisionSpec, type TriageSettings } from "./decision.ts";

const spec: DecisionSpec<"a" | "b"> = {
  subject: "thing",
  keepQuestion: "Keep this?",
  keep: { true: "yes", false: "no" },
  categoryQuestion: "Which?",
  categories: { a: "first", b: "second" },
};
const triage: TriageSettings = { mode: "model", model: "clef", instructions: " Keep Ann. ", threshold: 0.6 };
const answer = (keep: unknown, choice: unknown = "b") => ({ answers: { keep: { noul: keep }, category: { choice } } });

describe("buildDecisionRequest", () => {
  it("carries the spec's questions, the state untouched, and the owner's words", () => {
    const request = buildDecisionRequest(spec, { x: 1 }, triage);
    expect(request).toMatchObject({ model: "clef", state: { x: 1 }, questions: { keep: { type: "noul", criteria: spec.keep }, category: { type: "choice", criteria: spec.categories } } });
    expect(request.questions.keep.instructions).toBe("Keep this? The owner says: Keep Ann.");
  });
});

describe("askDecisionModel", () => {
  const fallback = heuristicDecision<"a" | "b">(false);

  it("answers from the model at or above the threshold", async () => {
    const run = vi.fn().mockResolvedValue(answer(0.6));
    expect(await askDecisionModel(spec, {}, triage, { run }, fallback)).toEqual({ keep: true, pKeep: 0.6, category: "b", model: "clef" });
    expect(run.mock.calls[0]![0]).toBe("@cf/cloudflare/clef");
  });

  it("reads a category outside the spec as none", () => {
    expect(mapDecisionResult(spec, answer(0.9, "c"), triage).category).toBeNull();
  });

  it.each([
    ["no binding", undefined],
    ["a thrown error", { run: () => Promise.reject(new Error("503")) }],
    ["a malformed answer", { run: () => Promise.resolve({ answers: { keep: "yes" } }) }],
  ])("returns the fallback on %s", async (_label, ai) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await askDecisionModel(spec, {}, triage, ai, fallback)).toBe(fallback);
  });
});

describe("triage schemas", () => {
  const schema = triageSchema(["all", "model"], "all");

  it("fills the default mode and every other default from nothing", () => {
    expect(schema.parse(undefined)).toEqual({ mode: "all", model: "clef-flash", instructions: "", threshold: 0.5 });
  });

  it("rejects a mode the source does not offer", () => {
    expect(schema.safeParse({ mode: "heuristic" }).success).toBe(false);
    expect(triagePatchSchema(["all", "model"]).safeParse({ mode: "heuristic" }).success).toBe(false);
  });
});
