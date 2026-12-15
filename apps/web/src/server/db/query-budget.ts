import { AsyncLocalStorage } from "node:async_hooks";

/** D1 allows this many queries (each statement of a batch counts) in one Worker invocation; later ones fail. */
export const D1_QUERY_LIMIT = 1000;

/**
 * One budget per scheduled invocation. Invocations can share an isolate and overlap, so the count follows the async
 * context of the work an invocation starts (`waitUntil` enrichment included) and not a module variable.
 */
const scope = new AsyncLocalStorage<{ spent: number }>();

/** Runs `job` with a fresh budget; every D1 statement it starts, however deep, counts against it. */
export function withQueryBudget<T>(job: () => Promise<T>): Promise<T> {
  return scope.run({ spent: 0 }, job);
}

/** Called once per statement sent to D1 (`db()` wraps the binding to do it). Outside a budget it counts nothing. */
export function countQuery(): void {
  const budget = scope.getStore();
  if (budget) budget.spent++;
}

export function queriesSpent(): number {
  return scope.getStore()?.spent ?? 0;
}

export function queriesLeft(): number {
  return D1_QUERY_LIMIT - queriesSpent();
}
