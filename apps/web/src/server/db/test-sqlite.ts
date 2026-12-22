import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { countQuery } from "./query-budget.ts";
import * as schema from "./schema.ts";

const migrations = new URL("../../../migrations/", import.meta.url);

/**
 * The app's real schema, built by running every migration on an in-memory SQLite, behind the same Drizzle API `db()`
 * returns. A test that mocks `db/client.ts` with this runs the real queries and constraints; only the D1 transport
 * differs; a batch runs its statements in order, each counted as one query like D1 does. `hooks.beforeQuery` runs
 * ahead of every query, so a test can put another request's writes between two queries of the code under test.
 */
export function testDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));
  const hooks: { beforeQuery?: (() => Promise<void>) | undefined } = {};
  const run = async (query: string, params: unknown[], method: string) => {
    await hooks.beforeQuery?.();
    countQuery();
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    if (method === "run") {
      statement.run(...(params as never[]));
      return { rows: [] as unknown[] };
    }
    const rows = statement.all(...(params as never[])) as unknown as unknown[][];
    // A `get` with no row is `undefined`, which an empty array would not be.
    return { rows: (method === "get" ? rows[0] : rows) as unknown[] };
  };
  const db = drizzle(run, async (queries) => {
    const results = [];
    for (const q of queries) results.push(await run(q.sql, q.params, q.method));
    return results;
  }, { schema });
  return { db, sqlite, hooks };
}
