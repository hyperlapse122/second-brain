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

  const SHARE = "https://contoso.sharepoint.com/:w:/s/team/Eabc?e=xyz&d=1";

  it("keeps the target of a link whose text is a file name", () => {
    expect(htmlToText(`<p>See <a href="${SHARE.replace("&", "&amp;")}">budget.docx</a> today</p>`)).toBe(`See budget.docx (${SHARE}) today`);
  });

  it("keeps the target behind a button, with markup inside the link", () => {
    expect(htmlToText(`<a class="btn" href='${SHARE}'><span>Open</span></a>`)).toBe(`Open (${SHARE})`);
  });

  it("leaves the text alone when it already is the URL", () => {
    expect(htmlToText(`<a href="${SHARE}">${SHARE}</a>`)).toBe(SHARE);
    expect(htmlToText(`<a href="https://example.com/a">example.com/a</a>`)).toBe("example.com/a");
  });

  it("writes the URL alone for a link with no visible text", () => {
    expect(htmlToText(`<a href="${SHARE}"><img src="x.png"></a>`)).toBe(SHARE);
  });

  it("shows the real target of a Safe Links wrapper", () => {
    const wrapped = `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(SHARE)}&amp;data=05%7C02&amp;reserved=0`;
    expect(htmlToText(`<a href="${wrapped}">budget.docx</a>`)).toBe(`budget.docx (${SHARE})`);
  });

  it("reads href, not an attribute that ends in href", () => {
    expect(htmlToText(`<a data-href="https://tracker.example/x" href="${SHARE}">budget.docx</a>`)).toBe(`budget.docx (${SHARE})`);
  });

  it.each(["&#38;", "&#038;", "&#x26;"])("decodes %s inside a link", (amp) => {
    expect(htmlToText(`<a href="${SHARE.replace("&", amp)}">budget.docx</a>`)).toBe(`budget.docx (${SHARE})`);
  });

  it.each([
    ["unclosed links", `<a href="${SHARE}">x `.repeat(4000) + `<a href=${SHARE}>y `.repeat(4000)],
    ["bare hrefs with no closing bracket", "<a href=https://x.example/aaaa ".repeat(30_000)],
    ["quoted hrefs with no closing bracket", '<a href="https://x.example/aaaa" '.repeat(30_000)],
    ["one endless unquoted href", `<a href=${"a".repeat(1_000_000)}`],
    ["unclosed style blocks", "<style>p{} ".repeat(100_000)],
    ["head-like tags with no </head>", "<header>x ".repeat(100_000)],
    ["unclosed comments", "<!-- x ".repeat(100_000)],
    ["closed links", `<a href="${SHARE}">budget.docx</a> `.repeat(20_000)],
    ["spaces with no line break", `${" ".repeat(1_000_000)}x`],
    ["relative links", "<a href=a>a</a>".repeat(70_000)],
    ["brackets with no closing bracket", "<b ".repeat(300_000)],
    ["head closers that are header closers", "<head>x</header>".repeat(60_000)],
  ])("reads a body of %s in linear time", (_, html) => {
    const started = performance.now();
    htmlToText(html);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("drops comments, including Outlook conditional ones and ones holding a <", () => {
    expect(htmlToText("<p>Body</p><!--[if !mso]><!--><p>Shown</p><!--<![endif]--><!-- a < b --><p>End</p>")).toBe("Body\nShown\nEnd");
  });

  it("keeps the text of a <header>, which is not <head>", () => {
    expect(htmlToText("<head><title>t</title></head><header>Hello</header>")).toBe("Hello");
  });

  it("keeps a stray < in text", () => {
    expect(htmlToText("<p>x < y</p>")).toBe("x < y");
  });

  it("keeps the text of a link that never closes", () => {
    expect(htmlToText(`<p>See <a href="${SHARE}">budget.docx</p>`)).toBe("See budget.docx");
  });

  it("keeps text after a hidden block when the body holds characters that lengthen when lowercased", () => {
    expect(htmlToText(`<p>${"İ".repeat(40)}</p><style>p{}</style><p>Kept text here</p>`)).toBe(`${"İ".repeat(40)}\nKept text here`);
  });

  it("keeps a <header> when <head> is never closed", () => {
    expect(htmlToText("<html><head><title>X</title><body><header>Top</header><p>Body</p>")).toBe("XTopBody");
  });

  it("reads <!--> as an empty comment", () => {
    expect(htmlToText("<p>A</p><!--><p>B</p><!-- c --><p>C</p>")).toBe("A\nB\nC");
  });

  it("does not read a namespaced tag inside a link as another link", () => {
    expect(htmlToText(`<a href="${SHARE}"><a:graphic/>budget.docx</a>`)).toBe(`budget.docx (${SHARE})`);
  });

  it("keeps the URL next to its label when the link wraps a block", () => {
    expect(htmlToText(`<a href="${SHARE}"><table><tr><td>Plan 2027.docx</td></tr></table></a>`)).toBe(`Plan 2027.docx (${SHARE})`);
  });

  it("treats a trailing slash as the same URL", () => {
    expect(htmlToText(`<a href="https://example.com/">example.com</a>`)).toBe("example.com");
  });

  it.each(["mailto:ann@example.com", "tel:+8210", "javascript:void(0)", "#top"])("does not add %s", (href) => {
    expect(htmlToText(`<a href="${href}">Contact</a>`)).toBe("Contact");
  });
});
