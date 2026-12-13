import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof createDb>;

function createDb() {
  return drizzle(env.DB, { schema });
}

let cached: Db | undefined;

/** One Drizzle instance per isolate; D1 bindings are safe to share across requests. */
export function db(): Db {
  cached ??= createDb();
  return cached;
}
