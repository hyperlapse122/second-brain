import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CI applies migrations before it deploys the new worker, so the old worker runs on the new schema for a while.
// Drizzle names every column in its selects, so removing or renaming one the old worker knows breaks it.
const DESTRUCTIVE = /\b(drop\s+table|alter\s+table\s+\S+\s+drop|rename)\b/i;
// A destructive migration must say why the worker already deployed no longer reads what it removes.
const CONTRACT = /^\s*--\s*contract:\s*\S/m;

const dir = new URL("../../../migrations/", import.meta.url);
const migrations = readdirSync(dir).filter((file) => file.endsWith(".sql"));

describe("migrations", () => {
  it.each(migrations)("%s removes nothing the deployed worker still reads", (file) => {
    const sql = readFileSync(new URL(file, dir), "utf8");
    if (!DESTRUCTIVE.test(sql.replace(/--.*$/gm, ""))) return;
    expect(sql, "Add a '-- contract: <why the deployed worker no longer reads it>' line, and ship the code change first").toMatch(CONTRACT);
  });
});
