export const WORKSPACE_KINDS = ["personal", "work", "client", "other"] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];

export const WORKSPACE_COLORS = ["slate", "violet", "blue", "teal", "green", "amber", "orange", "rose"] as const;
export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

export const LIFECYCLE_STATUSES = ["active", "archived"] as const;
export type LifecycleStatus = (typeof LIFECYCLE_STATUSES)[number];

export const CONTAINER_KINDS = ["project", "area", "resource"] as const;
export type ContainerKind = (typeof CONTAINER_KINDS)[number];

export const NOTE_KINDS = [
  "note",
  "idea",
  "decision",
  "preference",
  "fact",
  "task",
  "reference",
  "journal",
  "meeting",
  "review",
  "output",
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const NOTE_STATUSES = ["canonical", "draft", "deprecated"] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

export const ENRICH_STATES = ["pending", "done", "failed"] as const;

export const LINK_TYPES = ["relates_to", "supersedes", "duplicate_of", "part_of", "follows", "contradicts"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/** `applying` and `reverting` mean one request holds the proposal and is writing notes; no other action may start until it ends. */
export const DREAM_STATUSES = ["pending", "applying", "applied", "reverting", "dismissed", "reverted", "stale"] as const;
export type DreamStatus = (typeof DREAM_STATUSES)[number];

export const DREAM_IN_PROGRESS = ["applying", "reverting"] as const satisfies readonly DreamStatus[];
export const isDreamInProgress = (status: DreamStatus): boolean => (DREAM_IN_PROGRESS as readonly DreamStatus[]).includes(status);

export const LINK_PROVENANCES = ["explicit", "inferred"] as const;

export const INTEGRATION_PROVIDERS = ["notion", "ical", "imap", "m365", "google", "github"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];
/** Every note `source` an integration writes. A Microsoft 365 row writes `m365` for mail, `teams` for chats, and `outlook-calendar` for events. */
export const INTEGRATION_NOTE_SOURCES = [...INTEGRATION_PROVIDERS, "teams", "outlook-calendar"] as const;
/** A calendar note's due date is when the event starts, so a past one is not an overdue task. */
export const CALENDAR_NOTE_SOURCES = ["ical", "outlook-calendar"] as const satisfies readonly (typeof INTEGRATION_NOTE_SOURCES)[number][];
export const isCalendarSource = (source: string): boolean => (CALENDAR_NOTE_SOURCES as readonly string[]).includes(source);
/** Note sources whose text is someone else's, or whose sync owns the note: mirrors, mail, and reviews. No agent or model rewrites them. */
export const UNTRUSTED_NOTE_SOURCES: readonly string[] = [...INTEGRATION_NOTE_SOURCES, "email", "review"];
/** The providers whose rows have no secret to hand over: the owner signs in through OAuth, and the row starts as `signin`. */
export const SIGNIN_PROVIDERS = ["m365", "google", "github"] as const satisfies readonly IntegrationProvider[];
export type SigninProvider = (typeof SIGNIN_PROVIDERS)[number];
export const needsSignin = (provider: string): provider is SigninProvider => (SIGNIN_PROVIDERS as readonly string[]).includes(provider);
/**
 * The providers the owner signs in to once, for every workspace. The tokens live on the account connection, and an
 * integration row of such a provider holds none. The other sign-in providers keep theirs on each row.
 */
export const ACCOUNT_PROVIDERS = ["github"] as const satisfies readonly SigninProvider[];
export type AccountProvider = (typeof ACCOUNT_PROVIDERS)[number];
export const usesAccountLogin = (provider: string): provider is AccountProvider => (ACCOUNT_PROVIDERS as readonly string[]).includes(provider);
export const ACCOUNT_PROVIDER_NAMES: Record<AccountProvider, string> = { github: "GitHub" };
/** `signin`: the owner has not completed, or has lost, the sign-in. */
export const ACCOUNT_STATUSES = ["active", "signin"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
/** The providers whose rows carry a Teams chat policy. */
const CHAT_PROVIDERS = ["m365"] as const satisfies readonly IntegrationProvider[];
export const hasChatPolicy = (provider: string): boolean => (CHAT_PROVIDERS as readonly string[]).includes(provider);
/** The providers whose rows carry Drive selectors: which files they mirror. */
const DRIVE_PROVIDERS = ["google"] as const satisfies readonly IntegrationProvider[];
export const hasDriveSources = (provider: string): boolean => (DRIVE_PROVIDERS as readonly string[]).includes(provider);
/** The providers whose rows carry a GitHub scope: which issues, pull requests, and discussions they mirror. */
const GITHUB_PROVIDERS = ["github"] as const satisfies readonly IntegrationProvider[];
export const hasGithubScope = (provider: string): boolean => (GITHUB_PROVIDERS as readonly string[]).includes(provider);
/** The providers whose notes stand for a mail in a mailbox: they store a summary and read the original back. */
export const MAIL_PROVIDERS = ["imap", "m365"] as const satisfies readonly IntegrationProvider[];
/** Whether a note's `source` is a mailbox, so its content is a summary of an email. A Teams note's source is `teams`. */
export const isMailSource = (source: string): boolean => (MAIL_PROVIDERS as readonly string[]).includes(source);
/** How the ingest agent got a note source. */
export const SOURCE_VIAS = ["web", "mcp"] as const;
export type SourceVia = (typeof SOURCE_VIAS)[number];

/** How the brain signs in to a remote MCP server: static headers, or an OAuth login the owner completes once. */
export const MCP_AUTH_KINDS = ["headers", "oauth"] as const;
export type McpAuthKind = (typeof MCP_AUTH_KINDS)[number];

/** `signin`: the owner has not completed (or has lost) the OAuth login the source needs, so scheduled syncs skip it. */
export const INTEGRATION_STATUSES = ["active", "error", "paused", "signin"] as const;
