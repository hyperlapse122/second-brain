import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import { backoffMs, createSender, MAX_REFUSALS, transition, type OutboxItem, type SenderDeps } from "./outbox";

const HOME = "https://home.example";
const OTHER = "https://other.example";

const item = (key: string, state: OutboxItem["state"] = { kind: "queued" }): OutboxItem => ({
  key,
  at: "2026-01-01T00:00:00.000Z",
  origin: HOME,
  workspace: null,
  source: "mobile",
  body: { type: "text", content: key },
  state,
  attempts: 0,
  refusals: 0,
  notBefore: 0,
});

/** As a share target writes one while signed out. */
const unclaimed = (key: string): OutboxItem => ({ ...item(key), origin: null, source: "ios-share" });

describe("transition", () => {
  it("removes only an item that was being sent", () => {
    expect(transition(item("a", { kind: "sending" }), { type: "sent" })).toBeNull();
    expect(transition(item("a"), { type: "sent" })).toEqual(item("a"));
  });

  it("queues again what was being sent when the app died", () => {
    expect(transition(item("a", { kind: "sending" }), { type: "launched" })).toMatchObject({ state: { kind: "queued" }, attempts: 1 });
  });

  it("keeps a permanent failure until the owner asks for another try", () => {
    const failed = item("a", { kind: "failed", message: "no", retryable: false, workspaceRefused: false });
    expect(transition(failed, { type: "send" })).toEqual(failed);
    expect(transition({ ...failed, attempts: 3 }, { type: "retry" })).toMatchObject({ state: { kind: "queued" }, attempts: 0 });
  });

  it("stops retrying an item the server keeps failing on, but never one that is only offline", () => {
    const fail = (current: OutboxItem, answered: boolean) =>
      transition(transition(current, { type: "send" })!, { type: "failed", message: "503", retryable: true, answered, workspaceRefused: false, now: 0 })!;
    let refused = item("a");
    let offlineItem = item("b");
    for (let i = 0; i < MAX_REFUSALS; i += 1) {
      refused = fail(refused, true);
      offlineItem = fail(offlineItem, false);
    }
    expect(refused.state).toMatchObject({ kind: "failed", retryable: false });
    expect(offlineItem.state).toMatchObject({ kind: "failed", retryable: true });
    expect(transition(refused, { type: "retry" })).toMatchObject({ attempts: 0, refusals: 0, state: { kind: "queued" } });
  });

  it("waits longer after each failure, up to five minutes", () => {
    expect([1, 2, 3, 20].map(backoffMs)).toEqual([2000, 4000, 8000, 300_000]);
  });
});

function setup(items: OutboxItem[], send: SenderDeps["send"], signedInTo: string | null = HOME) {
  const store = new Map(items.map((i) => [i.key, i]));
  const sent = vi.fn(send);
  const scheduled: number[] = [];
  const clock = { now: 1_000_000 };
  const session = { origin: signedInTo, shareWorkspace: null as string | null };
  /** What was still waiting each time the lists were told to read again. */
  const refreshed: string[][] = [];
  const drain = createSender({
    list: async () => [...store.values()],
    put: async (next) => {
      if (store.has(next.key)) store.set(next.key, next);
    },
    remove: async (done) => {
      store.delete(done.key);
    },
    send: sent,
    sent: () => refreshed.push([...store.keys()]),
    destination: async () => (session.origin === null ? null : { origin: session.origin, shareWorkspace: session.shareWorkspace }),
    schedule: (ms) => scheduled.push(ms),
    now: () => clock.now,
  });
  return { store, sent, scheduled, refreshed, clock, session, drain };
}

const HOUR = 3_600_000;
const answer = (status: number) => new ApiError({ status, code: "x", message: "x" });
const offline = () => new ApiError({ status: null, code: "network", message: "offline" });

describe("sender", () => {
  it("sends every waiting item once, even when asked twice", async () => {
    const { store, sent, drain } = setup([item("a"), item("b")], async () => {});
    await Promise.all([drain(), drain()]);
    expect(sent.mock.calls.map(([i]) => i.key)).toEqual(["a", "b"]);
    expect(store.size).toBe(0);
  });

  it("picks up an item added while it was sending", async () => {
    const context = setup([item("a")], async (current) => {
      if (current.key === "a") {
        context.store.set("b", item("b"));
        void context.drain();
      }
    });
    await context.drain();
    expect(context.store.size).toBe(0);
  });

  it("tries one item at a time while offline, and again later", async () => {
    const { store, sent, scheduled, drain } = setup([item("a"), item("b")], async () => {
      throw offline();
    });
    await drain();
    expect(sent).toHaveBeenCalledTimes(1);
    expect([...store.keys()]).toEqual(["a", "b"]);
    expect(scheduled).toEqual([2000]);
  });

  it("sends the others when the oldest item never gets an answer", async () => {
    const { store, drain } = setup([item("huge"), item("b"), item("c")], async ({ key }) => {
      if (key === "huge") throw offline();
    });
    await drain();
    await drain();
    expect([...store.keys()]).toEqual(["huge"]);
  });

  it("sends the oldest first among items tried equally often", async () => {
    const { sent, drain } = setup([{ ...item("new"), at: "2026-01-02T00:00:00.000Z" }, item("old")], async () => {});
    await drain();
    expect(sent.mock.calls.map(([i]) => i.key)).toEqual(["old", "new"]);
  });

  it("goes past a refused item and keeps it for the owner", async () => {
    const { store, scheduled, drain } = setup([item("a"), item("b")], async (current) => {
      if (current.key === "a") throw new ApiError({ status: 400, code: "bad_request", message: "no" });
    });
    await drain();
    expect([...store.keys()]).toEqual(["a"]);
    expect(store.get("a")?.state).toMatchObject({ kind: "failed", retryable: false });
    expect(scheduled).toEqual([]);
  });

  it("refreshes the lists once an item is on the server, and not for one that failed", async () => {
    const { refreshed, drain } = setup([item("a"), item("b")], async ({ key }) => {
      if (key === "a") throw new ApiError({ status: 400, code: "invalid", message: "no" });
    });
    await drain();
    expect(refreshed).toEqual([["a"]]);
  });

  it.each([403, 404])("lets the owner send an item to the default workspace when its own is refused with %i", async (status) => {
    const { store, drain } = setup([{ ...item("a"), workspace: "gone" }], async ({ workspace }) => {
      if (workspace !== null) throw answer(status);
    });
    await drain();
    const refused = store.get("a")!;
    expect(refused.state).toMatchObject({ kind: "failed", retryable: false, workspaceRefused: true });
    store.set("a", transition(refused, { type: "retryInDefault" })!);
    await drain();
    expect(store.size).toBe(0);
  });

  it("sends a share to the default workspace by itself when the chosen one is gone", async () => {
    const { store, sent, drain } = setup([{ ...item("a"), source: "android-share", workspace: "gone" }], async ({ workspace }) => {
      if (workspace !== null) throw answer(404);
    });
    await drain();
    expect(sent.mock.calls.map(([i]) => i.workspace)).toEqual(["gone", null]);
    expect(store.size).toBe(0);
  });

  it("does not blame the workspace when the item asked for none", async () => {
    const { store, drain } = setup([item("a")], async () => {
      throw answer(403);
    });
    await drain();
    expect(store.get("a")?.state).toMatchObject({ kind: "failed", workspaceRefused: false });
  });

  it("treats an unreadable file as permanent", async () => {
    const { store, drain } = setup([item("a")], async () => {
      throw new Error("ENOENT");
    });
    await drain();
    expect(store.get("a")?.state).toMatchObject({ kind: "failed", retryable: false });
  });

  it("spreads the tries of an item the server keeps failing on over more than a day, however often the app is opened", async () => {
    const { store, sent, scheduled, clock, drain } = setup([item("a")], async () => {
      throw answer(503);
    });
    const start = clock.now;
    for (;;) {
      await drain();
      await drain();
      if (sent.mock.calls.length === MAX_REFUSALS) break;
      clock.now += scheduled.at(-1)!;
    }
    expect(clock.now - start).toBeGreaterThan(24 * HOUR);
    expect(store.get("a")?.state).toMatchObject({ kind: "failed", retryable: false });
  });

  it("sends at once when the owner asks, whatever the wait", async () => {
    let status = 503;
    const { store, drain } = setup([item("a")], async () => {
      if (status === 503) throw answer(status);
    });
    await drain();
    status = 201;
    await drain();
    expect(store.size).toBe(1);
    store.set("a", transition(store.get("a")!, { type: "retry" })!);
    await drain();
    expect(store.size).toBe(0);
  });

  it.each([408, 429])("never gives up on an item answered with %i", async (status) => {
    const { store, sent, drain } = setup([item("a")], async () => {
      throw answer(status);
    });
    for (let i = 0; i < MAX_REFUSALS + 1; i += 1) await drain();
    expect(sent).toHaveBeenCalledTimes(MAX_REFUSALS + 1);
    expect(store.get("a")?.state).toMatchObject({ kind: "failed", retryable: true });
  });

  it("leaves items alone while signed out", async () => {
    const { store, sent, drain } = setup([item("a")], async () => {}, null);
    await drain();
    expect(sent).not.toHaveBeenCalled();
    expect(store.get("a")?.state).toEqual({ kind: "queued" });
  });

  it("sends an item only to the server it was recorded for", async () => {
    const { store, sent, scheduled, session, drain } = setup([item("a"), { ...item("b"), origin: OTHER }], async () => {});
    await drain();
    expect(sent.mock.calls.map(([i, origin]) => [i.key, origin])).toEqual([["a", HOME]]);
    expect(store.get("b")).toEqual({ ...item("b"), origin: OTHER });
    expect(scheduled).toEqual([]);
    session.origin = OTHER;
    await drain();
    expect(sent.mock.calls.map(([i, origin]) => [i.key, origin])).toEqual([["a", HOME], ["b", OTHER]]);
  });

  it("gives a share made while signed out to the next server and the workspace chosen there", async () => {
    const { sent, session, drain } = setup([unclaimed("a")], async () => {}, null);
    await drain();
    expect(sent).not.toHaveBeenCalled();
    Object.assign(session, { origin: OTHER, shareWorkspace: "work" });
    await drain();
    expect(sent.mock.calls).toMatchObject([[{ key: "a", workspace: "work" }, OTHER]]);
  });

  it("keeps a share with the server it was given to, even when it could not be sent there", async () => {
    const { store, sent, session, drain } = setup([unclaimed("a"), unclaimed("b")], async () => {
      throw offline();
    });
    await drain();
    session.origin = OTHER;
    sent.mockClear();
    await drain();
    expect(sent).not.toHaveBeenCalled();
    expect([...store.values()].map((i) => i.origin)).toEqual([HOME, HOME]);
  });

  it("releases the item when the session ends mid-send", async () => {
    const { store, drain } = setup([item("a")], async () => {
      throw new ApiError({ status: 401, code: "signed_out", message: "Signed out" });
    });
    await drain();
    expect(store.get("a")).toMatchObject({ state: { kind: "queued" }, attempts: 0 });
  });
});
