import { z } from "zod";
import { EMPTY_GITHUB_SCOPE, githubScopeSchema, storedGithubScopeSchema } from "../../shared/github.ts";

/** Plain `integrations.config` of a GitHub row: what it mirrors. The sign-in is the owner's account connection. */
export const githubConfigSchema = z.object({
  label: z.string().default(""),
  scope: storedGithubScopeSchema.default(EMPTY_GITHUB_SCOPE),
});

/** The config of a row being created, which has to name an owner. */
export const newGithubConfigSchema = githubConfigSchema.extend({
  // An absent scope is validated as an empty one, so the refusal says what to pick.
  scope: githubScopeSchema.prefault(EMPTY_GITHUB_SCOPE),
});
