import { describe, expect, it } from "vitest";
import { mentionLink, noteRefIds, splitMentionLinks, withoutMentionLinks } from "./mention-links";

const NOTE_ID = "n_0123456789abcdefghjkmn";
const OTHER_NOTE_ID = "n_zyxwvtsrqpnmkjhgfedcba";
const CONTAINER_ID = "pj_0123456789abcdefghjkmn";

describe("mentionLink", () => {
  it("writes one link shape per kind", () => {
    expect(mentionLink({ kind: "note", id: NOTE_ID, label: "주간 회의" })).toBe(`[주간 회의](/notes/${NOTE_ID})`);
    expect(mentionLink({ kind: "container", id: CONTAINER_ID, label: "새 웹" })).toBe(`[새 웹](/para/${CONTAINER_ID})`);
    expect(mentionLink({ kind: "workspace", slug: "work", label: "회사" })).toBe("[회사](/?ws=work)");
  });

  it("escapes brackets in the label", () => {
    expect(mentionLink({ kind: "note", id: NOTE_ID, label: "웹 [초안]" })).toBe(`[웹 \\[초안\\]](/notes/${NOTE_ID})`);
  });
});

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
    const label = "웹 [초안] \\ 끝";
    expect(splitMentionLinks(mentionLink({ kind: "note", id: NOTE_ID, label }))).toEqual([
      { label, target: { kind: "note", noteId: NOTE_ID } },
    ]);
  });

  it("leaves every other link and every other text as it was", () => {
    const text = [
      "[x](https://example.com)",
      `[y](/notes/${NOTE_ID}/edit)`,
      `[y](/notes/${NOTE_ID}?v=1)`,
      `[z](/para/${NOTE_ID})`,
      "[w](/?ws=A B)",
      "[v](/notes/n_short)",
    ].join(" ");
    expect(splitMentionLinks(text)).toEqual([text]);
    expect(splitMentionLinks("그냥 질문")).toEqual(["그냥 질문"]);
    expect(splitMentionLinks("")).toEqual([]);
  });

  it("does not read an image as a mention", () => {
    const text = `![도표](/notes/${NOTE_ID}) 와 ![로고](/?ws=work)`;
    expect(splitMentionLinks(text)).toEqual([text]);
    expect(splitMentionLinks(`![도표](/notes/${NOTE_ID})[회의](/notes/${NOTE_ID})`)).toEqual([
      `![도표](/notes/${NOTE_ID})`,
      { label: "회의", target: { kind: "note", noteId: NOTE_ID } },
    ]);
  });
});

describe("withoutMentionLinks", () => {
  it("keeps the labels and the words round them", () => {
    expect(withoutMentionLinks(`[회사](/?ws=work)에서 [새 웹](/para/${CONTAINER_ID}) 찾아 줘`)).toBe("회사에서 새 웹 찾아 줘");
  });
});

describe("noteRefIds", () => {
  it("reads the id of a note link, labels with escaped brackets included", () => {
    expect(noteRefIds(`회의 정리는 [주간 회의](/notes/${NOTE_ID})에 있다`)).toEqual([NOTE_ID]);
    expect(noteRefIds(`[웹 \\[초안\\]](/notes/${NOTE_ID})`)).toEqual([NOTE_ID]);
  });

  it("keeps first-appearance order and drops repeats", () => {
    expect(noteRefIds(`[b](/notes/${OTHER_NOTE_ID}) [a](/notes/${NOTE_ID}) [again](/notes/${OTHER_NOTE_ID})`)).toEqual([OTHER_NOTE_ID, NOTE_ID]);
  });

  it("takes notes only, not containers or workspaces", () => {
    expect(noteRefIds(`[c](/para/${CONTAINER_ID}) [w](/?ws=work) [n](/notes/${NOTE_ID})`)).toEqual([NOTE_ID]);
  });

  it("ignores an image, a longer path, an outside host, and a bare id", () => {
    const text = [`![x](/notes/${OTHER_NOTE_ID})`, `[x](/notes/${NOTE_ID}/edit)`, `[x](https://example.com/notes/${NOTE_ID})`, `[${NOTE_ID}]`].join("\n");
    expect(noteRefIds(text)).toEqual([]);
  });
});
