import { describe, expect, it } from "vitest";
import { parseDriveRef } from "./drive.ts";

const ID = "1aBcDeFgHiJkLmNoPqRsTuVwXyZ_0123-45";

describe("parseDriveRef", () => {
  it.each([
    ID,
    `  ${ID}  `,
    `https://drive.google.com/drive/folders/${ID}`,
    `https://drive.google.com/drive/folders/${ID}?usp=sharing`,
    `https://drive.google.com/drive/u/2/folders/${ID}`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/drive/folders/${ID}?hl=ko`,
  ])("finds the id in %s", (input) => {
    expect(parseDriveRef(input)).toBe(ID);
  });

  it.each([
    `https://drive.google.com/file/d/${ID}/view`,
    `https://docs.google.com/document/d/${ID}/edit`,
    `https://docs.google.com/spreadsheets/d/${ID}/edit?id=${ID}`,
  ])("rejects the file URL %s, which names no folder", (input) => {
    expect(parseDriveRef(input)).toBeNull();
  });

  it.each(["", "short", "https://example.com/", "not an id with spaces", "https://drive.google.com/drive/my-drive"])("rejects %j", (input) => {
    expect(parseDriveRef(input)).toBeNull();
  });
});
