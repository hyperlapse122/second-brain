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

export interface Provider {
  /** The source has no secret to hand over; the owner signs in through OAuth instead, so a new row starts as `signin`. */
  needsSignin?: boolean;
  parseConfig(raw: unknown): Record<string, unknown>;
  validate(secret: string, config: Record<string, unknown>): Promise<{ label: string }>;
  sync(ctx: SyncContext): Promise<SyncOutcome>;
}

export const MAX_ITEMS_PER_RUN = 10;

export const timeoutSignal = () => AbortSignal.timeout(20_000);
