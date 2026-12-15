import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { countQuery } from "./query-budget.ts";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof createDb>;

/** The D1 binding, counting each statement prepared (a batch prepares one per statement) against the invocation's budget. */
function countedBinding(): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare") return (query: string) => (countQuery(), target.prepare(query));
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function createDb() {
  return drizzle(countedBinding(), { schema });
}

let cached: Db | undefined;

/** One Drizzle instance per isolate; D1 bindings are safe to share across requests. */
export function db(): Db {
  cached ??= createDb();
  return cached;
}
