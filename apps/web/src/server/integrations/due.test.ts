import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { describe, expect, it } from "vitest";
import * as schema from "../db/schema.ts";
import { dueIntegrations } from "./due.ts";

/** A real SQLite database with every migration applied, behind Drizzle's async proxy driver. */
function database() {
  // Rows here need no workspace; the query under test never joins one.
  const sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  const dir = new URL("../../../migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(new URL(file, dir), "utf8").split("--> statement-breakpoint")) if (statement.trim()) sqlite.exec(statement);
  }
  const d = drizzle(async (sql, params, method) => {
    const rows = sqlite.prepare(sql).all(...(params as never[])).map((r) => Object.values(r as object));
    return { rows: method === "get" ? rows[0] : rows } as { rows: unknown[] };
  }, { schema });
  const add = (id: string, status: string, lastAttemptAt: number | null) =>
    sqlite.prepare("INSERT INTO integrations (id, provider, name, workspace_id, secret_enc, status, last_attempt_at) VALUES (?, 'imap', ?, 'ws', '', ?, ?)").run(id, id, status, lastAttemptAt);
  return { d, add };
}

describe("dueIntegrations", () => {
  it("puts the integration whose last run started most recently, and never finished, at the back", async () => {
    const { d, add } = database();
    add("crashed", "active", 3_000); // its run stamped the attempt, then the isolate died
    add("older", "error", 1_000);
    add("newer", "active", 2_000);
    add("fresh", "active", null);
    add("paused", "paused", null);
    add("signin", "signin", null);
    expect((await dueIntegrations(d, 10)).map((r) => r.id)).toEqual(["fresh", "older", "newer", "crashed"]);
    expect((await dueIntegrations(d, 2)).map((r) => r.id)).toEqual(["fresh", "older"]);
  });
});
