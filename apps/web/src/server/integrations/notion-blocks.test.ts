import { describe, expect, it } from "vitest";
import { blocksToMarkdown, pageTitle, type NotionBlock } from "./notion-blocks.ts";

const text = (plain_text: string, extra = {}) => [{ plain_text, ...extra }];
const block = (type: string, data: object, children?: NotionBlock[]): NotionBlock => ({ type, [type]: data, children });

describe("blocksToMarkdown", () => {
  it("renders headings, lists, todos, code and nesting", () => {
    const md = blocksToMarkdown([
      block("heading_1", { rich_text: text("Plan") }),
      block("paragraph", { rich_text: [...text("Ship "), ...text("it", { annotations: { bold: true } })] }),
      block("numbered_list_item", { rich_text: text("one") }),
      block("numbered_list_item", { rich_text: text("two") }, [block("bulleted_list_item", { rich_text: text("nested") })]),
      block("to_do", { rich_text: text("test"), checked: true }),
      block("code", { rich_text: text("x = 1"), language: "python" }),
      block("unsupported_thing", {}),
    ]);
    expect(md).toBe("# Plan\nShip **it**\n1. one\n2. two\n  - nested\n- [x] test\n```python\nx = 1\n```");
  });
  it("finds the title property", () => {
    expect(pageTitle({ Name: { type: "title", title: text("My page") }, Tags: { type: "multi_select" } })).toBe("My page");
  });
});
