import type { ModelMessage } from "@tanstack/ai";
import { describe, expect, it } from "vitest";
import { withoutPendingToolCall } from "./ask-transcript.ts";

const user = (content: string): ModelMessage => ({ role: "user", content });
const answer = (content: string): ModelMessage => ({ role: "assistant", content });
const calls = (...ids: Array<string>): ModelMessage => ({
  role: "assistant",
  content: null,
  toolCalls: ids.map((id) => ({ id, type: "function" as const, function: { name: "update_note", arguments: "{}" } })),
});
const result = (toolCallId: string): ModelMessage => ({ role: "tool", content: "{}", toolCallId });

describe("withoutPendingToolCall", () => {
  it("keeps a completed call and its result", () => {
    const transcript = [user("노트 고쳐줘"), calls("c1"), result("c1"), answer("고쳤어요")];
    expect(withoutPendingToolCall(transcript)).toEqual(transcript);
  });

  it("drops a pending call back to the user turn", () => {
    const transcript = [user("노트 고쳐줘"), calls("c1")];
    expect(withoutPendingToolCall(transcript)).toEqual([user("노트 고쳐줘")]);
  });

  it("keeps an assistant turn that proposes nothing", () => {
    const transcript = [user("뭐가 궁금해?"), answer("이렇게 생각해요")];
    expect(withoutPendingToolCall(transcript)).toEqual(transcript);
  });

  it("drops everything after the last open turn", () => {
    const transcript = [user("노트 고쳐줘"), calls("c1"), result("c1"), answer("곧 고칠게요"), calls("c2")];
    expect(withoutPendingToolCall(transcript)).toEqual([user("노트 고쳐줘"), calls("c1"), result("c1"), answer("곧 고칠게요")]);
  });

  it("keeps a half-answered turn when only one call of two is open", () => {
    const transcript = [user("두 개 고쳐줘"), calls("c1", "c2"), result("c1")];
    expect(withoutPendingToolCall(transcript)).toEqual([user("두 개 고쳐줘")]);
  });

  it("leaves an empty transcript empty", () => {
    expect(withoutPendingToolCall([])).toEqual([]);
  });
});
