import { z } from "zod";
import { DEFAULT_GITHUB_SCOPE, githubScopeSchema } from "../../shared/github.ts";

/** Plain `integrations.config` of a GitHub row: what it mirrors. The sign-in is the owner's account connection. */
export const githubConfigSchema = z.object({
  label: z.string().default(""),
  scope: githubScopeSchema.default(DEFAULT_GITHUB_SCOPE),
});
