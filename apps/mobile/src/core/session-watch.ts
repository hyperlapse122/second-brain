export type SessionState =
  | { status: "loading" }
  /** Storage could not be read, so nobody knows yet whether the owner is signed in. */
  | { status: "unreadable" }
  | { status: "signedOut" }
  | { status: "signedIn"; origin: string; clientId: string };

/**
 * Tells of sessions that start and end, beginning with the state found now. A session may have ended before anyone
 * watched, as when the background share send learns of it, so being signed out at the start counts as one that ended.
 */
export function watchSession(store: { get(): SessionState; subscribe(listener: () => void): () => void }, on: { started(): void; ended(): void }): () => void {
  let origin: string | null | undefined;
  const look = () => {
    const state = store.get();
    if (state.status === "loading" || state.status === "unreadable") return;
    const next = state.status === "signedIn" ? state.origin : null;
    if (next === origin) return;
    const before = origin;
    origin = next;
    if (next === null || before) on.ended();
    if (next !== null) on.started();
  };
  look();
  return store.subscribe(look);
}
