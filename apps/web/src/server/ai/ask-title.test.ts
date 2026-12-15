import type { ModelMessage } from "@tanstack/ai";
import { describe, expect, it } from "vitest";
import { titleFromMessages } from "./ask-title.ts";

const user = (content: ModelMessage["content"]): ModelMessage => ({ role: "user", content });
const text = (content: string) => ({ type: "text" as const, content });

const cases: Array<[name: string, messages: Array<ModelMessage>, expected: string]> = [
  ["string content", [user("내일 회의 준비 어떻게 할까?")], "내일 회의 준비 어떻게 할까?"],
  ["text parts", [user([text("가계부 정리"), text("방법 알려줘")])], "가계부 정리 방법 알려줘"],
  [
    "skips assistant and tool turns",
    [
      { role: "assistant", content: "무엇을 도와드릴까요?" },
      { role: "tool", content: "노트 본문", toolCallId: "c1" },
      user("이번 달 결제 내역"),
    ],
    "이번 달 결제 내역",
  ],
  ["collapses whitespace and newlines", [user("  첫 줄\n\n  둘째 줄  ")], "첫 줄 둘째 줄"],
  ["mention links read as their labels", [user("[새 웹](/para/pj_0123456789abcdefghjkmn)의 [회의](/notes/n_0123456789abcdefghjkmn) 정리")], "새 웹의 회의 정리"],
  ["trims to 80 characters", [user("가".repeat(100))], "가".repeat(80)],
  ["an empty first question is not a title", [user([text("")]), user("두 번째 질문")], "두 번째 질문"],
  ["no user message", [{ role: "assistant", content: "안녕하세요" }], ""],
  ["no messages", [], ""],
];

describe("titleFromMessages", () => {
  it.each(cases)("%s", (_name, messages, expected) => {
    expect(titleFromMessages(messages)).toBe(expected);
  });
});
