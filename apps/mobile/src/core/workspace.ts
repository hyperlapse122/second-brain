/**
 * A chosen workspace, or null for the default when it is known to be gone. `active` holds the slugs the server last
 * listed as active, or is null while that is not known.
 */
export const usableWorkspace = (chosen: string | null, active: readonly string[] | null): string | null =>
  chosen !== null && active !== null && !active.includes(chosen) ? null : chosen;
