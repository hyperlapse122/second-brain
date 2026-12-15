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
  ])("finds the id in %s", (input) => {
    expect(parseDriveRef(input)).toBe(ID);
  });

  it.each(["", "short", "https://example.com/", "not an id with spaces", "https://drive.google.com/drive/my-drive"])("rejects %j", (input) => {
    expect(parseDriveRef(input)).toBeNull();
  });
});
