import type { Integration } from "../db/schema.ts";
import type { Mirror } from "./mirror.ts";

export interface SyncContext {
  integration: Integration;
  secret: string;
  config: Record<string, unknown>;
  cursor: Record<string, unknown>;
  mirror: Mirror;
  now: number;
}

export interface SyncOutcome {
  cursor: Record<string, unknown>;
  created: number;
  updated: number;
  removed: number;
}

export interface Provider {
  parseConfig(raw: unknown): Record<string, unknown>;
  validate(secret: string, config: Record<string, unknown>): Promise<{ label: string }>;
  sync(ctx: SyncContext): Promise<SyncOutcome>;
}

export const MAX_ITEMS_PER_RUN = 10;

export const timeoutSignal = () => AbortSignal.timeout(20_000);
