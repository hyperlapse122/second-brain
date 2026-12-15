import { describe, expect, it } from "vitest";
import { mentionLink, type MentionItem } from "../lib/mention";
import { splitMentionLinks, withoutMentionLinks } from "./mention-links";

const NOTE_ID = "n_0123456789abcdefghjkmn";
const CONTAINER_ID = "pj_0123456789abcdefghjkmn";

describe("splitMentionLinks", () => {
  it("splits plain text from the three link shapes", () => {
    const text = `[회사](/?ws=work)에서 [새 웹](/para/${CONTAINER_ID}) 중 [주간 회의](/notes/${NOTE_ID}) 찾아 줘`;
    expect(splitMentionLinks(text)).toEqual([
      { label: "회사", target: { kind: "workspace", slug: "work" } },
      "에서 ",
      { label: "새 웹", target: { kind: "container", containerId: CONTAINER_ID } },
      " 중 ",
      { label: "주간 회의", target: { kind: "note", noteId: NOTE_ID } },
      " 찾아 줘",
    ]);
  });

  it("reads back what mentionLink wrote", () => {
    const item: MentionItem = { kind: "note", id: NOTE_ID, label: "웹 [초안] \\ 끝", workspaceId: "ws_a" };
    expect(splitMentionLinks(mentionLink(item))).toEqual([{ label: "웹 [초안] \\ 끝", target: { kind: "note", noteId: NOTE_ID } }]);
  });

  it("leaves every other link and every other text as it was", () => {
    const text = `[x](https://example.com) [y](/notes/${NOTE_ID}/edit) [z](/para/${NOTE_ID}) ![i](/notes/${NOTE_ID}) [w](/?ws=A B)`;
    expect(splitMentionLinks(text).filter((part) => typeof part !== "string")).toEqual([
      { label: "i", target: { kind: "note", noteId: NOTE_ID } },
    ]);
    expect(splitMentionLinks("그냥 질문")).toEqual(["그냥 질문"]);
    expect(splitMentionLinks("")).toEqual([]);
  });
});

describe("withoutMentionLinks", () => {
  it("keeps the labels and the words round them", () => {
    expect(withoutMentionLinks(`[회사](/?ws=work)에서 [새 웹](/para/${CONTAINER_ID}) 찾아 줘`)).toBe("회사에서 새 웹 찾아 줘");
  });
});
