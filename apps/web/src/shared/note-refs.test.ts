import { describe, expect, it } from "vitest";
import { noteRefIds } from "./note-refs";

const A = "n_0123456789abcdefghjkmn";
const B = "n_zyxwvtsrqpnmkjhgfedcba";

describe("noteRefIds", () => {
  it("reads the id of an internal note link", () => {
    expect(noteRefIds(`회의 정리는 [주간 회의](/notes/${A})에 있다`)).toEqual([A]);
  });

  it("keeps first-appearance order and drops repeats", () => {
    expect(noteRefIds(`[b](/notes/${B}) [a](/notes/${A}) [again](/notes/${B})`)).toEqual([B, A]);
  });

  it("reads a label that holds escaped brackets", () => {
    expect(noteRefIds(`[웹 \\[초안\\]](/notes/${A})`)).toEqual([A]);
  });

  it("ignores anything but an exact note link", () => {
    expect(
      noteRefIds(
        [
          `[x](/notes/${A}/edit)`,
          `[x](/notes/${A}?v=1)`,
          `[x](https://example.com/notes/${A})`,
          `[x](/para/${A})`,
          `![x](/notes/${B})`,
          `[x](/notes/n_short)`,
          `[${A}]`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});
