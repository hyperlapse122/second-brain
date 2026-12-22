import { and, isNull, ne, sql } from "drizzle-orm";
import type { ModelMessage } from "@tanstack/ai";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import {
  ACCOUNT_PROVIDERS,
  ACCOUNT_STATUSES,
  CONTAINER_KINDS,
  DREAM_STATUSES,
  ENRICH_STATES,
  INTEGRATION_PROVIDERS,
  INTEGRATION_STATUSES,
  LIFECYCLE_STATUSES,
  LINK_PROVENANCES,
  LINK_TYPES,
  NOTE_KINDS,
  MCP_AUTH_KINDS,
  NOTE_STATUSES,
  SOURCE_VIAS,
  WORKSPACE_KINDS,
  type ContainerKind,
  type LinkType,
  type NoteKind,
  type NoteStatus,
} from "../../shared/enums.ts";
import type { DreamChange, Versions } from "../../shared/dream.ts";

export {
  CONTAINER_KINDS,
  INTEGRATION_PROVIDERS,
  LINK_TYPES,
  NOTE_KINDS,
  NOTE_STATUSES,
  WORKSPACE_KINDS,
  type ContainerKind,
  type LinkType,
  type NoteKind,
  type NoteStatus,
};

const now = sql`(unixepoch('subsec') * 1000)`;
const timestamp = (name: string) => integer(name, { mode: "number" });

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  kind: text("kind", { enum: WORKSPACE_KINDS }).notNull().default("personal"),
  status: text("status", { enum: LIFECYCLE_STATUSES }).notNull().default("active"),
  color: text("color").notNull().default("slate"),
  description: text("description").notNull().default(""),
  createdAt: timestamp("created_at").notNull().default(now),
});

export const containers = sqliteTable(
  "containers",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text("kind", { enum: CONTAINER_KINDS }).notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    outcome: text("outcome").notNull().default(""),
    deadlineAt: timestamp("deadline_at"),
    status: text("status", { enum: LIFECYCLE_STATUSES }).notNull().default("active"),
    /** Bumped by every edit, so a dream proposal can tell the container changed since it read it. */
    version: integer("version").notNull().default(1),
    /** Set by each write to identify the row a guarded batch wrote. */
    writeToken: text("write_token"),
    createdAt: timestamp("created_at").notNull().default(now),
    updatedAt: timestamp("updated_at").notNull().default(now),
  },
  (t) => [index("containers_workspace").on(t.workspaceId, t.status, t.kind)],
);

export interface NewContainer {
  kind: ContainerKind;
  name: string;
  description: string;
  outcome: string;
}

/** Where the classifier thinks an unfiled note goes. One of the two, never both. */
export type Suggestion = { type: "existing"; containerId: string } | { type: "new"; container: NewContainer };

export const notes = sqliteTable(
  "notes",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    containerId: text("container_id").references(() => containers.id),
    suggestion: text("suggestion", { mode: "json" }).$type<Suggestion>(),
    title: text("title").notNull().default(""),
    content: text("content").notNull(),
    kind: text("kind", { enum: NOTE_KINDS }).notNull().default("note"),
    status: text("status", { enum: NOTE_STATUSES }).notNull().default("canonical"),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    source: text("source").notNull().default("web"),
    client: text("client").notNull().default(""),
    externalUrl: text("external_url"),
    summary: text("summary").notNull().default(""),
    highlights: text("highlights", { mode: "json" }).$type<string[]>().notNull().default([]),
    dueAt: timestamp("due_at"),
    doneAt: timestamp("done_at"),
    remindedAt: timestamp("reminded_at"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    enrichState: text("enrich_state", { enum: ENRICH_STATES }).notNull().default("pending"),
    enrichAttempts: integer("enrich_attempts").notNull().default(0),
    vectorCount: integer("vector_count").notNull().default(0),
    version: integer("version").notNull().default(1),
    /** Set by each write to identify the row a guarded batch wrote. */
    writeToken: text("write_token"),
    createdAt: timestamp("created_at").notNull().default(now),
    updatedAt: timestamp("updated_at").notNull().default(now),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    index("notes_workspace_created").on(t.workspaceId, t.createdAt),
    index("notes_container").on(t.containerId, t.updatedAt),
    index("notes_due").on(t.dueAt).where(sql`due_at IS NOT NULL AND done_at IS NULL AND deleted_at IS NULL`),
    index("notes_enrich").on(t.enrichState).where(sql`enrich_state <> 'done'`),
    index("notes_inbox").on(t.workspaceId).where(sql`container_id IS NULL AND deleted_at IS NULL`),
  ],
);

export const inboxNote = and(isNull(notes.containerId), ne(notes.kind, "review"))!;

export const noteVersions = sqliteTable(
  "note_versions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    noteId: text("note_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull(),
    status: text("status", { enum: NOTE_STATUSES }).notNull(),
    kind: text("kind", { enum: NOTE_KINDS }).notNull(),
    containerId: text("container_id"),
    workspaceId: text("workspace_id").notNull(),
    dueAt: timestamp("due_at"),
    doneAt: timestamp("done_at"),
    pinned: integer("pinned", { mode: "boolean" }),
    summary: text("summary"),
    highlights: text("highlights", { mode: "json" }).$type<string[]>(),
    reason: text("reason").notNull(),
    actor: text("actor").notNull(),
    createdAt: timestamp("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("note_versions_note").on(t.noteId, t.version)],
);

export const links = sqliteTable(
  "links",
  {
    sourceId: text("source_id").notNull(),
    targetId: text("target_id").notNull(),
    type: text("type", { enum: LINK_TYPES }).notNull(),
    provenance: text("provenance", { enum: LINK_PROVENANCES }).notNull(),
    weight: real("weight").notNull().default(0.5),
    note: text("note").notNull().default(""),
    carriedFrom: text("carried_from"),
    createdAt: timestamp("created_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.targetId, t.type] }), index("links_target").on(t.targetId)],
);

/**
 * Fixes a dream pass found, waiting for the owner. `key` is unique per workspace, so a rerun, or a pair the
 * owner dismissed, never makes a second row. `basis` holds the versions the proposal read and `applied` the versions
 * applying it produced.
 */
export const dreamProposals = sqliteTable(
  "dream_proposals",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    key: text("key").notNull(),
    change: text("change", { mode: "json" }).$type<DreamChange>().notNull(),
    reason: text("reason").notNull(),
    basis: text("basis", { mode: "json" }).$type<Versions>().notNull().default({}),
    applied: text("applied", { mode: "json" }).$type<Versions | null>(),
    status: text("status", { enum: DREAM_STATUSES }).notNull().default("pending"),
    createdAt: timestamp("created_at").notNull().default(now),
    resolvedAt: timestamp("resolved_at"),
    revertRequestedAt: timestamp("revert_requested_at"),
  },
  (t) => [
    uniqueIndex("dream_proposals_key").on(t.workspaceId, t.key),
    index("dream_proposals_status").on(t.workspaceId, t.status, t.createdAt),
  ],
);

/** The note versions at which a candidate pair was last looked at, so a dream looks again only after one of the notes changed. */
export const dreamPairs = sqliteTable(
  "dream_pairs",
  {
    lowId: text("low_id").notNull(),
    highId: text("high_id").notNull(),
    lowVersion: integer("low_version").notNull(),
    highVersion: integer("high_version").notNull(),
    checkedAt: timestamp("checked_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.lowId, t.highId] })],
);

export const accessTokens = sqliteTable("access_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  workspaceIds: text("workspace_ids", { mode: "json" }).$type<string[] | null>(),
  defaultWorkspaceId: text("default_workspace_id").notNull(),
  createdAt: timestamp("created_at").notNull().default(now),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt: timestamp("revoked_at"),
});

export const integrations = sqliteTable(
  "integrations",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: INTEGRATION_PROVIDERS }).notNull(),
    name: text("name").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    containerId: text("container_id"),
    secretEnc: text("secret_enc").notNull(),
    config: text("config", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    cursor: text("cursor", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    status: text("status", { enum: INTEGRATION_STATUSES }).notNull().default("active"),
    lastSyncedAt: timestamp("last_synced_at"),
    /** When the latest run started, written before it does any work; a run that died leaves it set. */
    lastAttemptAt: timestamp("last_attempt_at"),
    lastError: text("last_error"),
    /** The `state` of an OAuth login in progress, so the callback finds its integration. Cleared once used. */
    oauthState: text("oauth_state"),
    createdAt: timestamp("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("integrations_oauth_state_unique").on(t.oauthState)],
);

/** The owner's one sign-in to a provider that every workspace shares. */
export const accountConnections = sqliteTable(
  "account_connections",
  {
    provider: text("provider", { enum: ACCOUNT_PROVIDERS }).primaryKey(),
    /** The signed-in account's name; null until the first sign-in. */
    account: text("account"),
    /** The OAuth secret, AES-GCM; "" until the first sign-in starts. */
    secretEnc: text("secret_enc").notNull().default(""),
    status: text("status", { enum: ACCOUNT_STATUSES }).notNull().default("signin"),
    lastError: text("last_error"),
    /** The `state` of a sign-in in progress, so the callback finds its connection. Cleared once used. */
    oauthState: text("oauth_state").unique(),
    createdAt: timestamp("created_at").notNull().default(now),
  },
);

export const integrationItems = sqliteTable(
  "integration_items",
  {
    integrationId: text("integration_id").notNull(),
    externalId: text("external_id").notNull(),
    noteId: text("note_id").notNull(),
    version: text("version").notNull(),
    /** Where the source keeps the original (a mailbox and UID, a Graph id), so it can be read again. Each provider parses its own. */
    locator: text("locator", { mode: "json" }).$type<Record<string, unknown>>(),
    /** When the source last confirmed the original still exists. */
    checkedAt: timestamp("checked_at"),
    /** When the source reported the original deleted. */
    goneAt: timestamp("gone_at"),
    /** Set when this mirror deprecated the note because the original was gone, so only that deprecation is undone. */
    sourceDeprecated: integer("source_deprecated", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.integrationId, t.externalId] }), index("integration_items_note").on(t.noteId)],
);

/**
 * Remote MCP servers whose tools ingest and Ask may call. `allowedTools` is the owner's explicit allowlist of server
 * tool names; an empty list exposes nothing. `workspaceIds` scopes the server to notes of those workspaces (null = all).
 */
export const mcpServers = sqliteTable("mcp_servers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  authKind: text("auth_kind", { enum: MCP_AUTH_KINDS }).notNull().default("headers"),
  headersEnc: text("headers_enc"),
  /** AES-GCM JSON: the OAuth client registration, tokens, and the PKCE verifier of a login in progress. */
  oauthEnc: text("oauth_enc"),
  /** The `state` of the login in progress, so the callback finds its server. Cleared once used. */
  oauthState: text("oauth_state").unique(),
  allowedTools: text("allowed_tools", { mode: "json" }).$type<string[]>().notNull().default([]),
  workspaceIds: text("workspace_ids", { mode: "json" }).$type<string[] | null>(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastError: text("last_error"),
  lastCheckedAt: timestamp("last_checked_at"),
  createdAt: timestamp("created_at").notNull().default(now),
});

/** Material the ingest agent fetched for a note: a web page through Browser Run, or one MCP tool result. */
export const noteSources = sqliteTable(
  "note_sources",
  {
    noteId: text("note_id").notNull(),
    ref: text("ref").notNull(),
    via: text("via", { enum: SOURCE_VIAS }).notNull(),
    url: text("url"),
    title: text("title").notNull().default(""),
    content: text("content").notNull(),
    fetchedAt: timestamp("fetched_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.ref] })],
);

export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: text("id").primaryKey(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: timestamp("created_at").notNull().default(now),
  lastOkAt: timestamp("last_ok_at"),
  failCount: integer("fail_count").notNull().default(0),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
  updatedAt: timestamp("updated_at").notNull().default(now),
});

export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    noteId: text("note_id"),
    workspaceId: text("workspace_id"),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().default(now),
  },
  (t) => [index("events_note").on(t.noteId, t.createdAt), index("events_created").on(t.createdAt)],
);

export const mcpGrants = sqliteTable(
  "mcp_grants",
  {
    userId: text("user_id").notNull(),
    clientId: text("client_id").notNull(),
    workspaceIds: text("workspace_ids", { mode: "json" }).$type<string[] | null>(),
    defaultWorkspaceId: text("default_workspace_id").notNull(),
    canWrite: integer("can_write", { mode: "boolean" }).notNull(),
    clientName: text("client_name").notNull(),
    createdAt: timestamp("created_at").notNull().default(now),
    updatedAt: timestamp("updated_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] })],
);

// Ask conversations survive a reload and reach another device through D1, not browser storage.
export const askThreads = sqliteTable("ask_threads", {
  id: text("id").primaryKey(),
  title: text("title").notNull().default(""),
  createdAt: timestamp("created_at").notNull().default(now),
  updatedAt: timestamp("updated_at").notNull().default(now),
});

// One row per message, not one JSON column per thread: a long transcript must never grow into a single D1 statement.
export const askMessages = sqliteTable(
  "ask_messages",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => askThreads.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    message: text("message", { mode: "json" }).$type<ModelMessage>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.seq] })],
);

export type Workspace = typeof workspaces.$inferSelect;
export type Container = typeof containers.$inferSelect;
export type Note = typeof notes.$inferSelect;
export type NoteVersion = typeof noteVersions.$inferSelect;
export type Link = typeof links.$inferSelect;
export type Integration = typeof integrations.$inferSelect;
export type AccountConnection = typeof accountConnections.$inferSelect;
export type McpServer = typeof mcpServers.$inferSelect;
export type NoteSource = typeof noteSources.$inferSelect;
export type DreamProposal = typeof dreamProposals.$inferSelect;

export * from "./auth-schema.ts";
