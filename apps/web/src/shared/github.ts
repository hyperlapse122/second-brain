import { z } from "zod";

/** `owner` (a user or an organization) or `owner/name`. Only characters GitHub allows in names, so a ref can go into a search query as it is. */
const GITHUB_REF = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}(?:\/[A-Za-z0-9._-]{1,100})?$/;
const githubRefSchema = z.string().trim().regex(GITHUB_REF, "not a GitHub owner or owner/name");

export const GITHUB_INVOLVEMENTS = ["mine", "all"] as const;
/** How many owners and repositories one row may name. */
export const MAX_GITHUB_REPOS = 30;

/**
 * Which issues, pull requests, and discussions a GitHub row mirrors. `repos` holds whole owners (`owner`, a user or an
 * organization) and single repositories (`owner/name`). `mine` narrows them to what the signed-in account opened, is
 * assigned to, was mentioned or asked for a review in, or commented on.
 *
 * This is the shape a row may hold: one made before an owner was required names none, and mirrors nothing until it does.
 */
export const storedGithubScopeSchema = z.object({
  involvement: z.enum(GITHUB_INVOLVEMENTS).default("mine"),
  repos: z.array(githubRefSchema).max(MAX_GITHUB_REPOS).default([]),
});
export type GithubScope = z.infer<typeof storedGithubScopeSchema>;

/** A scope that may be saved. Without an owner, one workspace would collect what belongs in another. */
export const githubScopeSchema = storedGithubScopeSchema.extend({
  repos: z.array(githubRefSchema).min(1, "Pick at least one owner (an organization or account) or owner/name repository").max(MAX_GITHUB_REPOS),
});

export const EMPTY_GITHUB_SCOPE: GithubScope = { involvement: "mine", repos: [] };

/** One picked owner: all of it while `repos` is empty, otherwise only those repositories, each as `owner/name`. */
export interface OwnerSelection {
  owner: string;
  repos: string[];
}

/** GitHub compares owner and repository names without case. */
export const sameGithubName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether a scope names this `owner/name` repository, by itself or with its whole owner. */
export const scopeCovers = ({ repos }: GithubScope, repo: string) => repos.some((ref) => sameGithubName(ref, ref.includes("/") ? repo : repo.split("/", 1)[0]!));

/** The flat `repos` of a scope by owner, in the order each owner first appears. A whole owner covers any repository also named. */
export function selectionFromRepos(repos: string[]): OwnerSelection[] {
  const owners: OwnerSelection[] = [];
  const whole = new Set<string>();
  for (const ref of repos) {
    const owner = ref.split("/", 1)[0]!;
    let entry = owners.find((o) => sameGithubName(o.owner, owner));
    if (!entry) owners.push((entry = { owner, repos: [] }));
    if (ref === owner) whole.add(entry.owner);
    else if (!entry.repos.some((repo) => sameGithubName(repo, ref))) entry.repos.push(ref);
  }
  return owners.map((o) => (whole.has(o.owner) ? { owner: o.owner, repos: [] } : o));
}

export const reposFromSelection = (selection: OwnerSelection[]): string[] => selection.flatMap((o) => (o.repos.length ? o.repos : [o.owner]));

/** A repository of `owner` in what was typed: its bare name, `owner/name`, or a github.com URL. Null for anything else. */
export function parseRepoOf(owner: string, input: string): string | null {
  const text = input.trim();
  const ref = parseGithubRef(text.includes("/") ? text : `${owner}/${text}`);
  const [login, name] = ref?.split("/") ?? [];
  return login && name && sameGithubName(login, owner) ? `${owner}/${name}` : null;
}

export type GithubOwnerKind = "user" | "organization";
/** What the GitHub App's installation on an owner lets the sign-in read beyond public repositories. */
export type GithubAppAccess = "none" | "all" | "selected" | "suspended";

export interface GithubOwner {
  login: string;
  kind: GithubOwnerKind;
  installed: GithubAppAccess;
}

/** The owners the signed-in account can pick. `installUrl` is where the App is added to another account, when known. */
export type GithubOwners = { signedIn: false; reason: string } | { signedIn: true; account: string; owners: GithubOwner[]; installUrl: string | null };

/** The owner or repository in what the owner pasted: `owner`, `owner/name`, or a github.com URL of either or of a page inside a repository. */
export function parseGithubRef(input: string): string | null {
  const text = input.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(?:orgs\/([^/?#]+)|([^/?#]+(?:\/[^/?#]+)?))/i.exec(text);
  const parsed = githubRefSchema.safeParse((url?.[1] ?? url?.[2] ?? text).replace(/\.git$/, ""));
  return parsed.success ? parsed.data : null;
}
