import { describe, expect, it } from "vitest";
import { buildMailContent, MAX_ATTACHMENT_CHARS } from "./note.ts";

const header = "From: Ann <ann@example.com>\nTo: me@example.com\nDate: 2026-12-01T00:00:00.000Z";

describe("buildMailContent", () => {
  it("is the header and body when there are no attachments", () => {
    expect(buildMailContent({ header, body: "Hello", attachments: [] })).toBe(`${header}\n\nHello`);
    expect(buildMailContent({ header, body: "", attachments: [] })).toBe(header);
  });

  it("lists read, decrypted, and skipped attachments in the design's format", () => {
    const content = buildMailContent({
      header,
      body: "See attached.",
      attachments: [
        { name: "report.pdf", kind: "text", markdown: "# Q3\nUp." },
        { name: "secret.docx", kind: "text", markdown: "Hidden.", mip: "decrypted" },
        { name: "big.zip", kind: "skipped", note: "건너뜀 (지원하지 않는 형식)" },
        { name: "locked.pfile", kind: "skipped", note: "보호됨 (복호화 불가)" },
      ],
    });
    expect(content).toBe(
      [
        header,
        "See attached.",
        [
          "## 첨부",
          "### report.pdf\n# Q3\nUp.",
          "### secret.docx (MIP 보호 → 복호화됨)\nHidden.",
          "### big.zip — 건너뜀 (지원하지 않는 형식)",
          "### locked.pfile — 보호됨 (복호화 불가)",
        ].join("\n"),
      ].join("\n\n"),
    );
  });

  it("marks a decrypted protected mail under the header", () => {
    expect(buildMailContent({ header, body: "Secret body", protectedMail: "decrypted", attachments: [] })).toBe(`${header}\n(MIP 보호 메일 → 복호화됨)\n\nSecret body`);
  });

  it("clips each file at 20,000 characters and spends at most 60,000 on all of them", () => {
    const big = "a".repeat(50_000);
    const content = buildMailContent({
      header,
      body: "",
      attachments: [1, 2, 3, 4].map((n) => ({ name: `f${n}.txt`, kind: "text" as const, markdown: big })),
    });
    expect(content).toContain(`### f1.txt\n${"a".repeat(MAX_ATTACHMENT_CHARS)}\n…(이하 생략)`);
    expect(content).toContain("### f3.txt\n");
    expect(content).toContain("### f4.txt — 건너뜀 (분량 초과)");
    expect(content.length).toBeLessThan(60_000 + 1_000);
  });

  it("keeps an untrusted file name on one line", () => {
    const content = buildMailContent({ header, body: "", attachments: [{ name: "a\n## Injected\nb.txt", kind: "skipped", note: "건너뜀 (지원하지 않는 형식)" }] });
    expect(content.split("\n").filter((l) => l.startsWith("##"))).toEqual(["## 첨부", "### a ## Injected b.txt — 건너뜀 (지원하지 않는 형식)"]);
  });
});
