import { describe, expect, it } from "vitest";
import { namedContainerOnly } from "./named-container";

describe("namedContainerOnly", () => {
  const web = { id: "pj_web", label: "새 웹" };
  const home = { id: "ar_home", label: "집" };

  it("returns the container when the instruction is only its name", () => {
    expect(namedContainerOnly("새 웹", [web])).toBe(web);
    expect(namedContainerOnly(" 새 웹 새 웹 ", [web])).toBe(web);
  });

  it("leaves a sentence to the model", () => {
    expect(namedContainerOnly("새 웹에 넣어 줘", [web])).toBeNull();
  });

  it("needs exactly one container", () => {
    expect(namedContainerOnly("새 웹 집", [web, home])).toBeNull();
    expect(namedContainerOnly("집", [web, home])).toBe(home);
    expect(namedContainerOnly("", [web])).toBeNull();
    expect(namedContainerOnly("그냥 말", [])).toBeNull();
  });

  it("forgets a pick whose name was edited out of the text", () => {
    expect(namedContainerOnly("새 우", [web])).toBeNull();
    expect(namedContainerOnly("집", [web, home])).toBe(home);
  });
});
