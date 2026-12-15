import { describe, expect, it } from "vitest";
import {
  applyMentionPick,
  findMention,
  groupMentionItems,
  MAX_MENTION_QUERY,
  mentionKeyAction,
  mentionLink,
  namedContainerOnly,
  splitMentionLinks,
  type MentionItem,
  type MentionKeyEvent,
} from "./mention";

const workspace = (label: string, id = label): MentionItem => ({ kind: "workspace", id, label });
const container = (label: string): MentionItem => ({ kind: "container", id: label, label });
const note = (label: string): MentionItem => ({ kind: "note", id: label, label });

/** The labels of one kind, in menu order, so a test reads like the menu. */
const labelsOf = (groups: ReturnType<typeof groupMentionItems>, kind?: MentionItem["kind"]) =>
  groups.filter((g) => !kind || g.kind === kind).flatMap((g) => g.items.map((i) => i.label));

describe("findMention", () => {
  it("opens at the start of the field", () => {
    expect(findMention("@프로", 3)).toEqual({ start: 0, end: 3, query: "프로" });
  });

  it("opens right after the trigger, before anything is typed", () => {
    expect(findMention("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("opens after whitespace and keeps the spaces inside the query", () => {
    expect(findMention("우유 사기 @새 웹", 10)).toEqual({ start: 6, end: 10, query: "새 웹" });
  });

  it("opens after an opening bracket", () => {
    expect(findMention("(@프로", 4)).toEqual({ start: 1, end: 4, query: "프로" });
  });

  it("does not open mid-word", () => {
    expect(findMention("a@b", 3)).toBeNull();
    expect(findMention("메일 h82@example.com", 20)).toBeNull();
    expect(findMention("x/@y", 4)).toBeNull();
    expect(findMention("@@", 2)).toBeNull();
  });

  it("does not open on a space right after the trigger", () => {
    expect(findMention("@ 라는 기호", 7)).toBeNull();
    expect(findMention("@", 1)).not.toBeNull();
  });

  it("closes on a newline in the query", () => {
    expect(findMention("@프로\n다음", 6)).toBeNull();
    expect(findMention("줄\n@프로", 5)).toEqual({ start: 2, end: 5, query: "프로" });
  });

  it("closes when the query grows past the cap", () => {
    const longest = `@${"ㄱ".repeat(MAX_MENTION_QUERY)}`;
    expect(findMention(longest, longest.length)).not.toBeNull();
    const tooLong = `@${"ㄱ".repeat(MAX_MENTION_QUERY + 1)}`;
    expect(findMention(tooLong, tooLong.length)).toBeNull();
  });

  it("ignores an @ that sits after the caret", () => {
    expect(findMention("@프로", 0)).toBeNull();
  });

  it("reads the last trigger before the caret", () => {
    expect(findMention("@프로 @영", 6)).toEqual({ start: 4, end: 6, query: "영" });
  });
});

describe("applyMentionPick", () => {
  const range = { start: 4, end: 7, query: "프로" };

  it("replaces the token and leaves the caret after the insertion", () => {
    expect(applyMentionPick("할 일 @프로 정리", range, "새 웹")).toEqual({ text: "할 일 새 웹 정리", caret: 7 });
  });

  it("adds one space when the next character is not whitespace", () => {
    expect(applyMentionPick("@프로정리", { start: 0, end: 3, query: "프로" }, "새 웹")).toEqual({
      text: "새 웹 정리",
      caret: 4,
    });
  });

  it("adds no space at the end of the text", () => {
    expect(applyMentionPick("할 일 @프로", range, "새 웹")).toEqual({ text: "할 일 새 웹", caret: 7 });
  });

  it("drops the token on an empty insert along with one space round it", () => {
    expect(applyMentionPick("@프로 우유 사기", { start: 0, end: 3, query: "프로" }, "")).toEqual({ text: "우유 사기", caret: 0 });
    expect(applyMentionPick("우유 @프로 사기", { start: 3, end: 6, query: "프로" }, "")).toEqual({ text: "우유 사기", caret: 3 });
    expect(applyMentionPick("우유 @프로", { start: 3, end: 6, query: "프로" }, "")).toEqual({ text: "우유 ", caret: 3 });
  });
});

describe("groupMentionItems", () => {
  it("ranks a prefix above a substring", () => {
    const items = [container("지난 프로젝트"), container("프로젝트 새 웹")];
    expect(labelsOf(groupMentionItems(items, "프로"))).toEqual(["프로젝트 새 웹", "지난 프로젝트"]);
  });

  it("folds ASCII case and strips combining marks", () => {
    const items = [container("Café 운영"), container("cafe 목록")];
    // Both are prefixes, so folding decides the match and the original order decides the rows.
    expect(labelsOf(groupMentionItems(items, "CAFE"))).toEqual(["Café 운영", "cafe 목록"]);
    expect(labelsOf(groupMentionItems(items, "cafe"))).toEqual(["Café 운영", "cafe 목록"]);
    expect(labelsOf(groupMentionItems(items, "카페"))).toEqual([]);
  });

  it("matches Korean initials, one per word", () => {
    const items = [workspace("세컨드 브레인"), workspace("세컨드 룸")];
    expect(labelsOf(groupMentionItems(items, "ㅅㅂ"))).toEqual(["세컨드 브레인"]);
    expect(labelsOf(groupMentionItems(items, "ㅅ"))).toEqual(["세컨드 브레인", "세컨드 룸"]);
  });

  it("matches syllable initials too", () => {
    expect(labelsOf(groupMentionItems([workspace("세컨드 브레인")], "ㅅㅋㄷ"))).toEqual(["세컨드 브레인"]);
  });

  it("matches a query with a space in it", () => {
    expect(labelsOf(groupMentionItems([container("새 웹·앱 서비스")], "새 웹"))).toEqual(["새 웹·앱 서비스"]);
  });

  it("keeps every label for an empty query", () => {
    const items = [workspace("개인"), container("새 웹")];
    expect(labelsOf(groupMentionItems(items, ""))).toEqual(["개인", "새 웹"]);
  });

  it("keeps notes in the order the server matched them, whatever their title says", () => {
    const items = [note("분기 계획"), note("프로 노트")];
    expect(labelsOf(groupMentionItems(items, "프로"), "note")).toEqual(["분기 계획", "프로 노트"]);
  });

  it("orders groups workspace, container, note and caps each at six", () => {
    const items = [
      note("프로 노트"),
      container("프로 컨테이너"),
      workspace("프로 워크스페이스"),
      ...[1, 2, 3, 4, 5, 6].map((n) => container(`프로 ${n}`)),
    ];
    const groups = groupMentionItems(items, "프로");
    expect(groups.map((g) => g.kind)).toEqual(["workspace", "container", "note"]);
    expect(groups.find((g) => g.kind === "container")?.items).toHaveLength(6);
    expect(groups.find((g) => g.kind === "container")?.items[0]?.label).toBe("프로 컨테이너");
  });

  it("drops groups nothing matched and every item no query matched", () => {
    expect(groupMentionItems([workspace("개인")], "없음")).toEqual([]);
  });
});

const NOTE_ID = "n_0123456789abcdefghjkmn";
const CONTAINER_ID = "pj_0123456789abcdefghjkmn";

describe("mentionLink", () => {
  it("writes one link shape per kind", () => {
    expect(mentionLink({ kind: "note", id: NOTE_ID, label: "주간 회의" })).toBe(`[주간 회의](/notes/${NOTE_ID})`);
    expect(mentionLink({ kind: "container", id: CONTAINER_ID, label: "새 웹" })).toBe(`[새 웹](/para/${CONTAINER_ID})`);
    expect(mentionLink({ kind: "workspace", id: "ws_1", slug: "work", label: "회사" })).toBe("[회사](/?ws=work)");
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
    const item: MentionItem = { kind: "note", id: NOTE_ID, label: "웹 [초안] \\ 끝" };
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

describe("mentionKeyAction", () => {
  const press = (key: string, over: Partial<MentionKeyEvent> = {}): MentionKeyEvent => ({
    key,
    isComposing: false,
    keyCode: 0,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...over,
  });

  it("moves, picks, and dismisses with the keys of the APG combobox", () => {
    expect(mentionKeyAction(press("ArrowDown"), 3)).toBe("next");
    expect(mentionKeyAction(press("ArrowUp"), 3)).toBe("previous");
    expect(mentionKeyAction(press("Enter"), 3)).toBe("pick");
    expect(mentionKeyAction(press("Tab"), 3)).toBe("pick");
    expect(mentionKeyAction(press("Escape"), 3)).toBe("dismiss");
    expect(mentionKeyAction(press("a"), 3)).toBeNull();
  });

  it("leaves every key to the IME while it composes", () => {
    for (const key of ["ArrowDown", "Enter", "Tab", "Escape"]) {
      expect(mentionKeyAction(press(key, { isComposing: true }), 3)).toBeNull();
    }
    // Safari reports the Enter that commits a composition as keyCode 229 with isComposing already false.
    expect(mentionKeyAction(press("Enter", { keyCode: 229 }), 3)).toBeNull();
  });

  it("lets a shortcut such as ⌘Enter through", () => {
    expect(mentionKeyAction(press("Enter", { metaKey: true }), 3)).toBeNull();
    expect(mentionKeyAction(press("Enter", { ctrlKey: true }), 3)).toBeNull();
  });

  it("leaves Enter and Tab to the field when no row is listed, but still lets Escape close the status line", () => {
    expect(mentionKeyAction(press("Enter"), 0)).toBeNull();
    expect(mentionKeyAction(press("Tab"), 0)).toBeNull();
    expect(mentionKeyAction(press("ArrowDown"), 0)).toBeNull();
    expect(mentionKeyAction(press("Escape"), 0)).toBe("dismiss");
  });
});

describe("namedContainerOnly", () => {
  const web = { id: "pj_web", label: "새 웹" };
  const home = { id: "ar_home", label: "집" };

  it("returns the container when the instruction is only its name", () => {
    expect(namedContainerOnly("새 웹", [web])).toBe("pj_web");
    expect(namedContainerOnly(" 새 웹 새 웹 ", [web])).toBe("pj_web");
  });

  it("leaves a sentence to the model", () => {
    expect(namedContainerOnly("새 웹에 넣어 줘", [web])).toBeNull();
  });

  it("needs exactly one container", () => {
    expect(namedContainerOnly("새 웹 집", [web, home])).toBeNull();
    expect(namedContainerOnly("집", [web, home])).toBe("ar_home");
    expect(namedContainerOnly("", [web])).toBeNull();
    expect(namedContainerOnly("그냥 말", [])).toBeNull();
  });

  it("forgets a pick whose name was edited out of the text", () => {
    expect(namedContainerOnly("새 우", [web])).toBeNull();
    expect(namedContainerOnly("집", [web, home])).toBe("ar_home");
  });
});
