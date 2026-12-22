import { z } from "zod";
import { DEFAULT_GITHUB_SCOPE, githubScopeSchema } from "../../shared/github.ts";

/** Plain `integrations.config` of a GitHub row: the account, and what it mirrors. There is no secret in it. */
export const githubConfigSchema = z.object({
  /** Set at login from the signed-in account. */
  login: z.string().optional(),
  label: z.string().default(""),
  scope: githubScopeSchema.default(DEFAULT_GITHUB_SCOPE),
});
