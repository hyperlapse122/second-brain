import { describe, expect, it } from "vitest";
import { watchSession, type SessionState } from "./session-watch";

const signedIn = (origin: string): SessionState => ({ status: "signedIn", origin, clientId: "c" });

function setup(state: SessionState) {
  const listeners = new Set<() => void>();
  const seen: string[] = [];
  const stop = watchSession(
    {
      get: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    { started: () => seen.push("started"), ended: () => seen.push("ended") },
  );
  const become = (next: SessionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return { seen, become, stop };
}

describe("watchSession", () => {
  it("reports a session that ended before anyone watched", () => {
    expect(setup({ status: "signedOut" }).seen).toEqual(["ended"]);
  });

  it("waits until the session is known", () => {
    const { seen, become } = setup({ status: "loading" });
    become({ status: "unreadable" });
    expect(seen).toEqual([]);
    become(signedIn("https://a.example"));
    expect(seen).toEqual(["started"]);
  });

  it("ends the session of one server before the next one starts", () => {
    const { seen, become, stop } = setup(signedIn("https://a.example"));
    become(signedIn("https://a.example"));
    expect(seen).toEqual(["started"]);
    become(signedIn("https://b.example"));
    expect(seen).toEqual(["started", "ended", "started"]);
    stop();
    become({ status: "signedOut" });
    expect(seen).toHaveLength(3);
  });
});
