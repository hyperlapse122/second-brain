import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { countQuery } from "./query-budget.ts";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof createDb>;

/** The statements `counted` made, so a batch can hand D1 the real ones. */
const unwrapped = new WeakMap<object, D1PreparedStatement>();

/** A statement that counts one query each time it is executed; one that is only prepared (or prepared twice) costs nothing. */
function counted(statement: D1PreparedStatement): D1PreparedStatement {
  const wrapper = new Proxy(statement, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== "function") return value;
      if (prop === "bind") return (...values: unknown[]) => counted(target.bind(...values));
      if (prop === "run" || prop === "all" || prop === "raw" || prop === "first") return (...args: unknown[]) => (countQuery(), value.apply(target, args));
      return value.bind(target);
    },
  });
  unwrapped.set(wrapper, statement);
  return wrapper;
}

/** The D1 binding, counting each statement executed (each statement of a batch too) against the invocation's budget. */
function countedBinding(): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare") return (query: string) => counted(target.prepare(query));
      if (prop === "batch") {
        return (statements: D1PreparedStatement[]) => {
          for (const _ of statements) countQuery();
          return target.batch(statements.map((s) => unwrapped.get(s) ?? s));
        };
      }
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
