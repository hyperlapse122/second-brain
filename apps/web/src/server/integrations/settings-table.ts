import { z } from "zod";
import { drivePatchSchema, type DriveSource } from "../../shared/drive.ts";
import { hasChatPolicy, hasDriveSources, hasGithubScope, isMailSource } from "../../shared/enums.ts";
import { EMPTY_GITHUB_SCOPE, githubScopeSchema } from "../../shared/github.ts";
import { githubConfigSchema } from "./github-config.ts";
import { googleConfigSchema } from "./google-config.ts";
import { applyMailPolicyPatch, mailPolicyPatchSchema, readMailPolicy } from "./mail/policy.ts";
import { applyChatPolicyPatch, chatPolicyPatchSchema, readChatPolicy } from "./teams-triage.ts";

/** One provider-level settings block of an integration row: where it lives in `config`, who has it, and how it is read and changed. */
interface SettingsBlock<Read, S extends z.ZodType> {
  /** The `config` key the block is stored under. The view shows it as `read(config)`, not as plain config. */
  configKey: string;
  /** What the "has no ..." error calls the block. */
  noun: string;
  applies(provider: string): boolean;
  /** Never throws: an absent or broken stored value reads as the default. */
  read(config: Record<string, unknown>): Read;
  patchSchema: S;
  /** What the MCP tool tells an agent about the patch field, when its name alone is not enough. */
  patchHint?: string;
  /** The value to store under `configKey` once `patch` is applied to the current config. */
  apply(config: Record<string, unknown>, patch: z.output<S>): unknown;
}

/** Types a block from its own `read` and `patchSchema`, so each `apply` sees its patch and the schema keeps its input type. */
const block = <Read, S extends z.ZodType>(b: SettingsBlock<Read, S>) => b;

/** What a Google row shows when its stored config cannot be read: the selection a new row starts with. */
const DEFAULT_DRIVE_SOURCES: DriveSource[] = [{ kind: "shared" }];

/**
 * Every settings block, keyed by the name it has in a view, an `updateIntegration` patch, the server function and the
 * MCP tool. A new block is one entry here plus a fields component in the dashboard. A patch that changes Drive selectors
 * or the GitHub scope needs no cursor reset: the cursor carries a fingerprint of them, so the next sync starts over by
 * itself.
 */
export const SETTINGS = {
  /** The triage and attachment policy of a mail integration (IMAP, Microsoft 365). */
  mail: block({
    configKey: "mail",
    noun: "mail policy",
    applies: isMailSource,
    read: readMailPolicy,
    patchSchema: mailPolicyPatchSchema,
    apply: (config, patch) => applyMailPolicyPatch(readMailPolicy(config), patch),
  }),
  /** The Teams chat policy of a Microsoft 365 integration. */
  chat: block({
    configKey: "chat",
    noun: "chat policy",
    applies: hasChatPolicy,
    read: readChatPolicy,
    patchSchema: chatPolicyPatchSchema,
    apply: (config, patch) => applyChatPolicyPatch(readChatPolicy(config), patch),
  }),
  /** Which Drive files a Google integration mirrors. New selectors replace the old ones whole. */
  drive: block({
    configKey: "sources",
    noun: "Drive sources",
    applies: hasDriveSources,
    read: (config) => ({ sources: googleConfigSchema.safeParse(config).data?.sources ?? DEFAULT_DRIVE_SOURCES }),
    patchSchema: drivePatchSchema,
    patchHint: "google rows only: the Drive selectors, replacing the old ones. The next sync lists everything again, imports new files, and removes files that no longer match.",
    apply: (_config, patch) => patch.sources,
  }),
  /** Which issues, pull requests, and discussions a GitHub integration mirrors. A new scope replaces the old one whole. */
  github: block({
    configKey: "scope",
    noun: "GitHub scope",
    applies: hasGithubScope,
    read: (config) => githubConfigSchema.safeParse(config).data?.scope ?? EMPTY_GITHUB_SCOPE,
    patchSchema: githubScopeSchema,
    patchHint: "github rows only: replaces the whole scope. involvement is mine (what the account opened, is assigned to, was mentioned or asked for a review in, or commented on) or all; repos is required and lists owners (an organization or a user, the signed-in account included) or owner/name repositories; list_github_owners shows the owners. Notes already made stay, and those outside the new scope stop updating.",
    apply: (_config, patch) => patch,
  }),
};

export type SettingsKey = keyof typeof SETTINGS;
/** What a view shows for each block: the block's value, or null for a provider without it. */
export type SettingsViews = { [K in SettingsKey]: ReturnType<(typeof SETTINGS)[K]["read"]> | null };
export type SettingsPatches = { [K in SettingsKey]?: z.output<(typeof SETTINGS)[K]["patchSchema"]> };

/** The blocks as a list, loosely typed so one loop can serve all of them. */
export const SETTINGS_BLOCKS = Object.entries(SETTINGS) as [SettingsKey, SettingsBlock<unknown, z.ZodType>][];

/** The optional patch field of each block, for a server function's or tool's input schema. */
export const settingsPatchShape = Object.fromEntries(SETTINGS_BLOCKS.map(([key, block]) => [key, block.patchHint ? block.patchSchema.optional().describe(block.patchHint) : block.patchSchema.optional()])) as {
  [K in SettingsKey]: z.ZodOptional<(typeof SETTINGS)[K]["patchSchema"]>;
};

/** The value of every block for a row, and the config without the keys the blocks own. */
export function splitConfig(provider: string, config: Record<string, unknown>): { plain: Record<string, unknown>; views: SettingsViews } {
  const owned = new Set(SETTINGS_BLOCKS.map(([, block]) => block.configKey));
  return {
    plain: Object.fromEntries(Object.entries(config).filter(([key]) => !owned.has(key) && key !== "loginGeneration")),
    views: Object.fromEntries(SETTINGS_BLOCKS.map(([key, block]) => [key, block.applies(provider) ? block.read(config) : null])) as SettingsViews,
  };
}

/** The `[json path, value]` writes a patch makes to a row's config. Throws for a block the provider does not have. */
export function settingsWrites(provider: string, config: Record<string, unknown>, patch: SettingsPatches, refuse: (message: string) => Error): [string, unknown][] {
  const given = SETTINGS_BLOCKS.filter(([key]) => patch[key]);
  for (const [, block] of given) if (!block.applies(provider)) throw refuse(`${provider} has no ${block.noun}`);
  return given.map(([key, block]) => [`$.${block.configKey}`, block.apply(config, patch[key])]);
}
