import { describe, expect, it } from "vitest";
import { githubScopeSchema, parseGithubRef } from "./github.ts";

describe("parseGithubRef", () => {
  it.each([
    ["octo", "octo"],
    [" octo/hello.world ", "octo/hello.world"],
    ["https://github.com/octo", "octo"],
    ["https://github.com/octo/hello/", "octo/hello"],
    ["github.com/octo/hello.git", "octo/hello"],
    ["https://github.com/orgs/octo/repositories", "octo"],
    ["https://github.com/octo/hello/pull/12#discussion", "octo/hello"],
  ])("reads %s as %s", (input, ref) => expect(parseGithubRef(input)).toBe(ref));

  it.each(["", "https://gitlab.com/octo/hello", "octo/hello/pulls", "octo hello", "octo/hello is:open", "repo:octo/hello"])("refuses %j", (input) => expect(parseGithubRef(input)).toBeNull());
});

describe("githubScopeSchema", () => {
  it("mirrors what involves the account by default, and needs a repository to mirror everything", () => {
    expect(githubScopeSchema.parse({})).toEqual({ involvement: "mine", repos: [] });
    expect(githubScopeSchema.safeParse({ involvement: "all", repos: [] }).success).toBe(false);
    expect(githubScopeSchema.safeParse({ involvement: "all", repos: ["octo"] }).success).toBe(true);
  });

  it("refuses a repository that would add words to the search", () => {
    expect(githubScopeSchema.safeParse({ repos: ["octo/hello OR user:evil"] }).success).toBe(false);
  });
});
