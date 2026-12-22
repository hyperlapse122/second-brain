import { describe, expect, it } from "vitest";
import { githubScopeSchema, parseGithubRef, parseRepoOf, reposFromSelection, selectionFromRepos, storedGithubScopeSchema } from "./github.ts";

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
  it.each(["mine", "all"] as const)("needs an owner or a repository to save %s", (involvement) => {
    expect(githubScopeSchema.safeParse({ involvement, repos: [] }).error?.issues[0]?.message).toMatch(/at least one owner/);
    expect(githubScopeSchema.safeParse({ involvement }).success).toBe(false);
    expect(githubScopeSchema.parse({ involvement, repos: ["octo"] })).toEqual({ involvement, repos: ["octo"] });
  });

  it("still reads a row stored before an owner was required", () => {
    expect(storedGithubScopeSchema.parse({})).toEqual({ involvement: "mine", repos: [] });
  });

  it("refuses a repository that would add words to the search", () => {
    expect(githubScopeSchema.safeParse({ repos: ["octo/hello OR user:evil"] }).success).toBe(false);
  });
});

describe("owners and repos", () => {
  it.each([
    [["octo"], [{ owner: "octo", repos: [] }]],
    [["octo/a", "acme", "octo/b"], [{ owner: "octo", repos: ["octo/a", "octo/b"] }, { owner: "acme", repos: [] }]],
  ])("maps %j to owners and back without losing what it mirrors", (repos, selection) => {
    expect(selectionFromRepos(repos)).toEqual(selection);
    expect(selectionFromRepos(reposFromSelection(selectionFromRepos(repos)))).toEqual(selection);
  });

  it("reads one owner under two spellings, and a whole owner covers its named repositories", () => {
    expect(selectionFromRepos(["Octo/a", "octo"])).toEqual([{ owner: "Octo", repos: [] }]);
    expect(reposFromSelection(selectionFromRepos(["octo", "octo/a"]))).toEqual(["octo"]);
  });

  it("reads one repository named twice as one", () => {
    expect(selectionFromRepos(["octo/a", "Octo/A", "octo/b"])).toEqual([{ owner: "octo", repos: ["octo/a", "octo/b"] }]);
  });

  it.each([
    ["hello", "Octo/hello"],
    ["octo/hello", "Octo/hello"],
    ["https://github.com/octo/hello/pull/3", "Octo/hello"],
    ["acme/hello", null],
    ["https://github.com/octo", null],
    ["two words", null],
    ["", null],
  ])("reads %j as a repository of Octo: %j", (input, ref) => expect(parseRepoOf("Octo", input)).toBe(ref));
});
