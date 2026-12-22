import { describe, expect, it } from "vitest";
import { fileName } from "./file-name";

describe("fileName", () => {
  it("keeps a name the server can route", () => {
    expect(fileName("회의 자료.PDF", "application/octet-stream")).toBe("회의 자료.PDF");
  });

  it("composes a decomposed name, as typed text is", () => {
    expect(fileName("회의.pdf".normalize("NFD"), "application/pdf")).toBe("회의.pdf");
  });

  it("adds the extension a type implies", () => {
    expect(fileName("document", "application/pdf")).toBe("document.pdf");
    expect(fileName("보고서 v2.최종", "application/pdf")).toBe("보고서 v2.최종.pdf");
    expect(fileName("notes", "text/x-python")).toBe("notes.txt");
    expect(fileName("blob", "application/zip")).toBe("blob");
  });

  it("makes a path or an empty name safe to store", () => {
    expect(fileName("../../etc/passwd", "text/plain")).toBe("_.._etc_passwd.txt");
    expect(fileName("  ", "image/png")).toBe("file.png");
    expect(fileName(`${"가".repeat(200)}.pdf`, "application/pdf")).toHaveLength(80);
  });
});
