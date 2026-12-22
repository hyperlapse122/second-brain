import type { Email } from "postal-mime";
import type { Integration } from "../db/schema.ts";
import type { Mirror } from "./mirror.ts";
import type { PatchSecret } from "./secret.ts";

export interface SyncContext {
  integration: Integration;
  secret: string;
  /** The signed-in account's name, for a provider whose login is the owner's account connection. */
  account?: string;
  config: Record<string, unknown>;
  cursor: Record<string, unknown>;
  mirror: Mirror;
  now: number;
  /** Saves a rotated secret (a refreshed OAuth login) without erasing what a concurrent run saved. */
  patchSecret: PatchSecret;
  /** Stores the cursor now, mid-run, so a run that dies resumes from here. The outcome's cursor replaces it at the end. */
  saveCursor(cursor: Record<string, unknown>): Promise<void>;
}

export interface SyncOutcome {
  cursor: Record<string, unknown>;
  created: number;
  updated: number;
  removed: number;
}

/** One mirrored mail as the brain knows it: its identity and, once known, where the mailbox keeps it. */
export interface MailRef {
  externalId: string;
  locator: Record<string, unknown> | null;
}

/** Where a mail is now. The locator can change (a move, a new UIDVALIDITY), so every find hands back the current one. */
export interface MailLocation {
  locator: Record<string, unknown>;
  /** A page that shows the mail in the provider's own client, when the provider has one. */
  url: string | null;
}

/**
 * Whether a mailbox still has a mail. `unknown` is a check that could not tell (a mail known only by a UID that a new
 * UIDVALIDITY voided, a folder the search did not reach), which must never count as gone.
 */
export type MailPresence = { state: "present"; at: MailLocation } | { state: "gone" } | { state: "unknown" };

/**
 * One open mailbox session. A sync reads new mail through it; the brain uses it to find a mirrored mail again and
 * read its original. A thrown error means the session itself failed, so the caller stops using it.
 */
export interface MailSource {
  locate(ref: MailRef): Promise<MailPresence>;
  /** The mail at a place `locate` returned, parsed; null when it moved away in between. */
  read(at: MailLocation): Promise<Email | null>;
  close(): Promise<void>;
}

/** What opening a mail source needs: the same row, secret, and config a sync gets. */
export type SourceContext = Pick<SyncContext, "integration" | "secret" | "account" | "config" | "patchSecret">;

export interface Provider {
  /**
   * The most D1 queries one `sync` can spend, counted from its code (see `query-cost.ts`). The cron starts a row only
   * when this and `QUERIES.run` still fit in the invocation's budget; `query-cost.test.ts` runs each provider at its worst.
   */
  maxQueries: number;
  parseConfig(raw: unknown): Record<string, unknown>;
  validate(secret: string, config: Record<string, unknown>): Promise<{ label: string }>;
  sync(ctx: SyncContext): Promise<SyncOutcome>;
  /** Mail providers only: opens the mailbox so a note's original can be read again. */
  openMailSource?(ctx: SourceContext): Promise<MailSource>;
}

export const MAX_ITEMS_PER_RUN = 10;

/** D1 binds at most 100 parameters to a query; a lookup by id leaves room for the columns it also binds. */
export const IDS_PER_QUERY = 90;

export const timeoutSignal = () => AbortSignal.timeout(20_000);
