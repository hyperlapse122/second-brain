import { describe, expect, it } from "vitest";
import { rtfToText } from "./rtf.ts";

describe("rtfToText", () => {
  it("keeps paragraphs and drops formatting groups", () => {
    const rtf = String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}\f0\fs20 Hello\par World\par}`;
    expect(rtfToText(rtf)).toBe("Hello\nWorld");
  });

  it("decodes escapes and unicode, and skips destinations marked with an asterisk", () => {
    const rtf = String.raw`{\rtf1{\*\generator Riched20}caf\'e9 \u54620?\u44544? {\*\htmltag64 <b>}ok \{x\}}`;
    expect(rtfToText(rtf)).toBe("café 한글 ok {x}");
  });
});
