import type { Email } from "postal-mime";
import type { Integration } from "../db/schema.ts";
import type { Mirror } from "./mirror.ts";
import type { PatchSecret } from "./secret.ts";

export interface SyncContext {
  integration: Integration;
  secret: string;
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

/** An open connection to one mailbox, for reading originals back and checking which mails still exist. */
export interface MailSource {
  /** The mail, parsed, or null when the mailbox no longer has it (deleted, or in the trash). */
  read(ref: MailRef): Promise<{ mail: Email; at: MailLocation } | null>;
  /**
   * Where each mail is now; null for a mail the mailbox no longer has. A ref left out of the map could not be
   * checked this time (a transient error), which is not the same as gone.
   */
  probe(refs: readonly MailRef[]): Promise<Map<string, MailLocation | null>>;
  close(): Promise<void>;
}

/** What opening a mail source needs: the same row, secret, and config a sync gets. */
export type SourceContext = Pick<SyncContext, "integration" | "secret" | "config" | "patchSecret">;

export interface Provider {
  /** The source has no secret to hand over; the owner signs in through OAuth instead, so a new row starts as `signin`. */
  needsSignin?: boolean;
  parseConfig(raw: unknown): Record<string, unknown>;
  validate(secret: string, config: Record<string, unknown>): Promise<{ label: string }>;
  sync(ctx: SyncContext): Promise<SyncOutcome>;
  /** Mail providers only: opens the mailbox so a note's original can be read again. */
  openMailSource?(ctx: SourceContext): Promise<MailSource>;
}

export const MAX_ITEMS_PER_RUN = 10;

export const timeoutSignal = () => AbortSignal.timeout(20_000);
