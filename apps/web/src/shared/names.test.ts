import { describe, expect, it } from "vitest";
import { nameKey } from "./names.ts";

describe("nameKey", () => {
  it("matches names that differ only in ASCII case", () => {
    expect(nameKey("Second-Brain 메일")).toBe(nameKey("second-brain 메일"));
  });

  it("keeps other letters apart, as SQLite lower() does", () => {
    expect(nameKey("Équipe")).not.toBe(nameKey("équipe"));
    expect(nameKey("Привет")).not.toBe(nameKey("привет"));
  });
});
