import { describe, expect, it } from "vitest";
import { buildMailNote, buildMailOriginal, MAX_ATTACHMENT_CHARS } from "./note.ts";

const header = "From: Ann <ann@example.com>\nTo: me@example.com\nDate: 2026-12-01T00:00:00.000Z";

describe("buildMailOriginal", () => {
  it("is the header and body when there are no attachments", () => {
    expect(buildMailOriginal({ header, body: "Hello", attachments: [] })).toBe(`${header}\n\nHello`);
    expect(buildMailOriginal({ header, body: "", attachments: [] })).toBe(header);
  });

  it("lists read, decrypted, and skipped attachments in the design's format", () => {
    const content = buildMailOriginal({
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
    expect(buildMailOriginal({ header, body: "Secret body", protectedMail: "decrypted", attachments: [] })).toBe(`${header}\n(MIP 보호 메일 → 복호화됨)\n\nSecret body`);
  });

  it("clips each file at 20,000 characters and spends at most 60,000 on all of them", () => {
    const big = "a".repeat(50_000);
    const content = buildMailOriginal({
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
    const content = buildMailOriginal({ header, body: "", attachments: [{ name: "a\n## Injected\nb.txt", kind: "skipped", note: "건너뜀 (지원하지 않는 형식)" }] });
    expect(content.split("\n").filter((l) => l.startsWith("##"))).toEqual(["## 첨부", "### a ## Injected b.txt — 건너뜀 (지원하지 않는 형식)"]);
  });
});

describe("buildMailNote", () => {
  const link = { id: "<a@example.com>", url: null };

  it("names the mail, holds the summary, and lists attachments by name and outcome only", () => {
    const content = buildMailNote({
      header,
      link,
      summary: "- Ship Friday",
      protectedMail: "decrypted",
      attachments: [
        { name: "report.pdf", kind: "text", markdown: "# Q3\nUp." },
        { name: "secret.docx", kind: "text", markdown: "Hidden.", mip: "decrypted" },
        { name: "empty.txt", kind: "text", markdown: " " },
        { name: "big.zip", kind: "skipped", note: "건너뜀 (지원하지 않는 형식)" },
      ],
    });
    expect(content).toBe(
      [
        `${header}\n메일 ID: <a@example.com>\n(MIP 보호 메일 → 복호화됨)`,
        "## 요약\n- Ship Friday",
        "## 첨부\n- report.pdf\n- secret.docx (MIP 보호 → 복호화됨)\n- empty.txt — 내용 없음\n- big.zip — 건너뜀 (지원하지 않는 형식)",
      ].join("\n\n"),
    );
    expect(content).not.toContain("Hidden.");
  });

  it("stays small however long the mail was", () => {
    expect(buildMailNote({ header, link: { id: "<a@example.com>", url: "https://mail.example/a" }, summary: "", attachments: [] })).toBe(
      `${header}\n메일 ID: <a@example.com>\n원본: https://mail.example/a\n\n## 요약\n(본문 없음)`,
    );
  });
});
