import { asc, inArray, sql } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { integrations } from "../db/schema.ts";

/**
 * The integrations a scheduled sync should run, least recently attempted first. Every run stamps `last_attempt_at`
 * before it starts, so the list rotates, and a run that killed the isolate goes to the back instead of dying first
 * again and starving the rest.
 */
export function dueIntegrations(d: BaseSQLiteDatabase<"async", unknown, Record<string, unknown>>, limit: number) {
  return d
    .select({ id: integrations.id, provider: integrations.provider })
    .from(integrations)
    .where(inArray(integrations.status, ["active", "error"]))
    .orderBy(sql`${integrations.lastAttemptAt} IS NOT NULL`, asc(integrations.lastAttemptAt))
    .limit(limit);
}
