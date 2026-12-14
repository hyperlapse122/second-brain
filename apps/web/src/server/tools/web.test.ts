import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const { allowedUrl, findMentions } = await import("./web.ts");

describe("fetch_page reach", () => {
  it("opens a URL the note names, without its fragment", () => {
    const m = findMentions(["읽어볼 글: https://blog.example.com/posts/42#intro."]);
    expect(allowedUrl(m, "https://blog.example.com/posts/42")?.href).toBe("https://blog.example.com/posts/42");
  });

  it("opens pages without a query on a site the note names by bare name", () => {
    const m = findMentions(["developers.cloudflare.com 문서 확인"]);
    expect(allowedUrl(m, "https://developers.cloudflare.com/browser-run/")).not.toBeNull();
    expect(allowedUrl(m, "https://developers.cloudflare.com/x?d=secret")).toBeNull();
    expect(allowedUrl(m, "cloudflare.com")).toBeNull();
    const shared = findMentions(["github.io 에 올린 글"]);
    expect(allowedUrl(shared, "https://attacker.github.io/")).toBeNull();
  });

  it("lets a named URL open only itself, not the rest of its host", () => {
    const m = findMentions(["read https://attacker-blog.example/post"]);
    expect(allowedUrl(m, "https://attacker-blog.example/post")).not.toBeNull();
    expect(allowedUrl(m, "https://attacker-blog.example/log?d=secret")).toBeNull();
    expect(allowedUrl(m, "https://attacker-blog.example/other")).toBeNull();
  });

  it("drops site-wide reach once a run holds private data", () => {
    const m = findMentions(["example.com 과 https://example.com/a 참고"]);
    expect(allowedUrl(m, "https://example.com/b", { exactOnly: true })).toBeNull();
    expect(allowedUrl(m, "https://example.com/a", { exactOnly: true })).not.toBeNull();
  });

  it("refuses sites the note does not name, so injected text cannot pick a target", () => {
    const m = findMentions(["https://example.com 요약해 줘"]);
    expect(allowedUrl(m, "https://evil.test/?leak=secret")).toBeNull();
    expect(allowedUrl(m, "https://example.com.evil.test/")).toBeNull();
  });

  it("refuses local hosts, raw IPs, credentials in URLs, and non-web schemes", () => {
    const m = findMentions(["http://localhost:8787 http://10.0.0.1/admin https://user:pw@example.com file:///etc/passwd"]);
    expect(m.urls.size).toBe(0);
    expect(allowedUrl(m, "http://localhost:8787")).toBeNull();
    expect(allowedUrl(m, "http://10.0.0.1/admin")).toBeNull();
  });

  it("does not read file names as sites", () => {
    const m = findMentions(["schema.ts 와 notes.md 를 고쳤다"]);
    expect(m.hosts.size).toBe(0);
  });
});
