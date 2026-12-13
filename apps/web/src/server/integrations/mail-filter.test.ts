import { describe, expect, it } from "vitest";
import { htmlToText, isAutomatedMail } from "./mail-filter.ts";

const h = (...pairs: Array<[string, string]>) => pairs.map(([key, value]) => ({ key, value }));

describe("isAutomatedMail", () => {
  it("keeps person-to-person mail", () => {
    expect(isAutomatedMail(h(["from", "Ann <ann@example.com>"], ["subject", "Lunch?"]), "ann@example.com")).toBe(false);
    expect(isAutomatedMail(h(["auto-submitted", "no"]), "ann@example.com")).toBe(false);
  });
  it.each([
    [h(["list-unsubscribe", "<mailto:x@y>"]), "news@shop.com"],
    [h(["precedence", "bulk"]), "ann@example.com"],
    [h(["auto-submitted", "auto-generated"]), "ann@example.com"],
    [h(["list-id", "<dev.example.com>"]), "ann@example.com"],
    [h(), "no-reply@example.com"],
    [h(), "mailer-daemon@example.com"],
  ])("skips automated mail %#", (headers, from) => {
    expect(isAutomatedMail(headers, from)).toBe(true);
  });
});

describe("htmlToText", () => {
  it("strips tags and decodes common entities", () => {
    expect(htmlToText("<style>p{}</style><p>Hi &amp; bye</p><p>Line<br>two</p>")).toBe("Hi & bye\nLine\ntwo");
  });
});
