import { z } from "zod";

/** `owner` (a user or an organization) or `owner/name`. Only characters GitHub allows in names, so a ref can go into a search query as it is. */
const GITHUB_REF = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}(?:\/[A-Za-z0-9._-]{1,100})?$/;
const githubRefSchema = z.string().trim().regex(GITHUB_REF, "not a GitHub owner or owner/name");

export const GITHUB_INVOLVEMENTS = ["mine", "all"] as const;

/**
 * Which issues, pull requests, and discussions a GitHub row mirrors. `mine` is what the signed-in account opened, is
 * assigned to, was mentioned or asked for a review in, or commented on. `repos` narrows either to these owners and
 * repositories; `all` without them would be every public repository, so it needs at least one.
 */
export const githubScopeSchema = z
  .object({
    involvement: z.enum(GITHUB_INVOLVEMENTS).default("mine"),
    repos: z.array(githubRefSchema).max(30).default([]),
  })
  .refine((scope) => scope.involvement === "mine" || scope.repos.length > 0, { message: "Mirroring everything needs at least one owner or repository", path: ["repos"] });
export type GithubScope = z.infer<typeof githubScopeSchema>;

export const DEFAULT_GITHUB_SCOPE: GithubScope = { involvement: "mine", repos: [] };

/** The owner or repository in what the owner pasted: `owner`, `owner/name`, or a github.com URL of either or of a page inside a repository. */
export function parseGithubRef(input: string): string | null {
  const text = input.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(?:orgs\/([^/?#]+)|([^/?#]+(?:\/[^/?#]+)?))/i.exec(text);
  const parsed = githubRefSchema.safeParse((url?.[1] ?? url?.[2] ?? text).replace(/\.git$/, ""));
  return parsed.success ? parsed.data : null;
}
