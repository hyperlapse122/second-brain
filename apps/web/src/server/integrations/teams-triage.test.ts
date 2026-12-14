import { describe, expect, it, vi } from "vitest";
import { buildChatTriageRequest, chatPolicySchema, readChatPolicy, triageChat, type ChatTriageInput } from "./teams-triage.ts";

const input: ChatTriageInput = {
  chat: "Project room",
  chatType: "group",
  participants: ["Ann", "Bob"],
  day: "2026-12-09",
  humanMessages: 3,
  transcript: `HEAD${"x".repeat(9000)}TAIL`,
};
const modelPolicy = chatPolicySchema.parse({ triage: { mode: "model", instructions: "Drop banter.", threshold: 0.6 } });
const answer = (keep: unknown, choice: unknown = "small_talk") => ({ answers: { keep: { type: "noul", noul: keep }, category: { choice } } });

describe("buildChatTriageRequest", () => {
  it("sends the head and tail of a long day, the owner's words, and the seven chat categories", () => {
    const request = buildChatTriageRequest(input, modelPolicy);
    const sent = (request.state as { transcript: string }).transcript;
    expect(sent.startsWith("HEAD")).toBe(true);
    expect(sent.endsWith("TAIL")).toBe(true);
    expect(sent).toHaveLength(6000 + "\n…\n".length);
    expect(request.state).toMatchObject({ chat: "Project room", participants: ["Ann", "Bob"], day: "2026-12-09", humanMessages: 3 });
    expect(request.questions.keep.instructions).toContain("Drop banter.");
    expect(Object.keys(request.questions.category.criteria)).toHaveLength(7);
  });

  it("sends a short day whole", () => {
    expect((buildChatTriageRequest({ ...input, transcript: "hi" }, modelPolicy).state as { transcript: string }).transcript).toBe("hi");
  });
});

describe("triageChat", () => {
  it("never calls the model in all mode, even for a bot-only day", async () => {
    const run = vi.fn();
    expect(await triageChat({ ...input, humanMessages: 0 }, chatPolicySchema.parse({ triage: { mode: "all" } }), { run })).toMatchObject({ keep: true, model: "all" });
    expect(run).not.toHaveBeenCalled();
  });

  it("skips a bot-only day in heuristic mode without calling the model", async () => {
    const run = vi.fn();
    const policy = chatPolicySchema.parse({ triage: { mode: "heuristic" } });
    expect((await triageChat({ ...input, humanMessages: 0 }, policy, { run })).keep).toBe(false);
    expect((await triageChat(input, policy, { run })).keep).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps at the threshold and drops below it", async () => {
    expect(await triageChat(input, modelPolicy, { run: async () => answer(0.6, "meeting") })).toMatchObject({ keep: true, category: "meeting", model: "clef-flash" });
    expect(await triageChat(input, modelPolicy, { run: async () => answer(0.59) })).toMatchObject({ keep: false, category: "small_talk" });
  });

  it.each([
    ["a thrown error", () => Promise.reject(new Error("503"))],
    ["a malformed answer", () => Promise.resolve({ answers: { keep: "yes" } })],
  ])("falls back to the heuristic on %s", async (_label, run) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await triageChat({ ...input, humanMessages: 0 }, modelPolicy, { run })).toEqual({ keep: false, pKeep: 0, category: null, model: "heuristic" });
    expect(await triageChat(input, modelPolicy, { run })).toMatchObject({ keep: true, model: "heuristic" });
  });
});

describe("readChatPolicy", () => {
  it("reads a config with no policy, or a broken one, as the model default", () => {
    expect(readChatPolicy({}).triage.mode).toBe("model");
    expect(readChatPolicy({ chat: { triage: { threshold: "high" } } }).triage.mode).toBe("model");
    expect(readChatPolicy({ chat: { triage: { mode: "model" } } }).triage.mode).toBe("model");
  });
});
