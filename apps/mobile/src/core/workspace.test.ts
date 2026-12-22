import { expect, it } from "vitest";
import { usableWorkspace } from "./workspace";

it("falls back to the default only for a workspace the server no longer lists", () => {
  expect(usableWorkspace("work", ["home", "work"])).toBe("work");
  expect(usableWorkspace("work", ["home"])).toBeNull();
  expect(usableWorkspace("work", null)).toBe("work");
  expect(usableWorkspace(null, ["home"])).toBeNull();
});
