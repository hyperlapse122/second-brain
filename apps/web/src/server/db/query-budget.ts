/** D1 allows this many queries (each statement of a batch counts) in one Worker invocation; later ones fail. */
export const D1_QUERY_LIMIT = 1000;

let spent = 0;

/** Called once per statement sent to D1 (`db()` wraps the binding to do it). */
export function countQuery(): void {
  spent++;
}

/** The scheduled handler calls this first, so the count covers one cron invocation. */
export function resetQueryBudget(): void {
  spent = 0;
}

export function queriesLeft(): number {
  return D1_QUERY_LIMIT - spent;
}
