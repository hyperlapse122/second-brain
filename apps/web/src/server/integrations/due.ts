import { and, asc, eq, exists, inArray, notInArray, or } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { accountConnections, integrations } from "../db/schema.ts";
import { ACCOUNT_PROVIDERS } from "../../shared/enums.ts";

/**
 * The integrations a scheduled sync should run, least recently attempted first. Every run stamps `last_attempt_at`
 * before it starts, so the list rotates, and a run that killed the isolate goes to the back instead of dying first
 * again and starving the rest. A row that reads through an account sign-in is due only while that connection is active.
 */
export function dueIntegrations(d: BaseSQLiteDatabase<"async", unknown, Record<string, unknown>>, limit: number) {
  const signedIn = d
    .select({ provider: accountConnections.provider })
    .from(accountConnections)
    .where(and(eq(accountConnections.provider, integrations.provider), eq(accountConnections.status, "active")));
  return d
    .select({ id: integrations.id, provider: integrations.provider })
    .from(integrations)
    .where(and(inArray(integrations.status, ["active", "error"]), or(notInArray(integrations.provider, [...ACCOUNT_PROVIDERS]), exists(signedIn))))
    .orderBy(asc(integrations.lastAttemptAt))
    .limit(limit);
}
