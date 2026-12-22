/** Regular width: the list and the note sit side by side. */
export const WIDE_WIDTH = 700;

export interface Handover {
  /** A note to show in the right pane. */
  select?: string;
  /** How many note screens to take off the stack. */
  dismiss?: number;
  /** A note to push over the list. */
  push?: string;
}

/**
 * What the focused screen does so the note the owner is reading survives a change of width, as when iPhone Duo folds.
 * `lastWide` is the width class this screen saw the last time it had the focus.
 */
export function handover(p: {
  wide: boolean;
  lastWide: boolean | null;
  screen: { kind: "list"; selected: string | null } | { kind: "note"; id: string; notesOnTop: number };
}): Handover {
  if (p.screen.kind === "note") return p.wide ? { select: p.screen.id, dismiss: p.screen.notesOnTop } : {};
  return !p.wide && p.lastWide === true && p.screen.selected ? { push: p.screen.selected } : {};
}

/** How many of the routes at the top of a stack are note screens. */
export function notesOnTop(routes: readonly { name: string }[], noteRoute: string): number {
  let count = 0;
  while (count < routes.length && routes[routes.length - 1 - count]!.name === noteRoute) count += 1;
  return count;
}
