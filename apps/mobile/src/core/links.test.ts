import { parseMarkdown } from "@tanstack/markdown/parser";
import { describe, expect, it } from "vitest";
import { linkCitations, linkTarget } from "./links";

const a = "n_0123456789abcdefghijkl";
const b = "n_zyxwvutsrqponmlkjihgfe";

describe("linkCitations", () => {
  it("numbers citations in order of first use", () => {
    expect(linkCitations(`가 [${a}] 나 [${b}] 다 [${a}]`)).toBe(`가 [[1]](/notes/${a}) 나 [[2]](/notes/${b}) 다 [[1]](/notes/${a})`);
  });

  it("leaves other brackets", () => {
    expect(linkCitations("[n_short] [x](y)")).toBe("[n_short] [x](y)");
  });
});

describe("linkTarget", () => {
  const origin = "https://brain.example.com";

  it("opens a note in the app, by path or by this server's address", () => {
    expect(linkTarget(`/notes/${a}`, origin)).toEqual({ type: "note", id: a });
    expect(linkTarget(`${origin}/notes/${a}?x=1`, origin)).toEqual({ type: "note", id: a });
  });

  it("sends another site's note path to the browser", () => {
    expect(linkTarget(`https://other.example/notes/${a}`, origin)).toMatchObject({ type: "external" });
  });

  it("ignores other schemes and relative paths", () => {
    expect(["javascript:alert(1)", "file:///etc/passwd", "dev.h82.secondbrain:/oauth", "/settings", "//evil.example"].map((href) => linkTarget(href, origin).type)).toEqual(["none", "none", "none", "none", "none"]);
  });
});

describe("the parser and the links together", () => {
  it("keeps a citation a link to the note", () => {
    const [paragraph] = parseMarkdown(linkCitations(`근거 [${a}]`)).children;
    expect(paragraph).toMatchObject({ type: "paragraph", children: [{ type: "text" }, { type: "link", href: `/notes/${a}` }] });
  });
});
