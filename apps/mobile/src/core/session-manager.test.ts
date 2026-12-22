import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import type { Tokens } from "./oauth";
import { createSessionManager, type Session, type SessionDeps } from "./session-manager";

const tokens = (n: number, expiresAt = 1_000_000): Tokens => ({ accessToken: `a${n}`, refreshToken: `r${n}`, expiresAt });
const session = (n: number, expiresAt?: number): Session => ({ origin: "https://b.example", clientId: "c", tokens: tokens(n, expiresAt) });

function setup(stored: Session | null, refresh: SessionDeps["refresh"]) {
  const state = { stored, full: false };
  const changes: (Session | null)[] = [];
  const spy = vi.fn(refresh);
  const manager = createSessionManager({
    load: async () => state.stored,
    save: async (next) => {
      if (state.full) throw new Error("keychain");
      state.stored = next;
    },
    refresh: spy,
    changed: (next) => changes.push(next),
    now: () => 0,
  });
  return { manager, state, changes, refresh: spy };
}

describe("session manager", () => {
  it("leaves a token that is still good", async () => {
    const { manager, refresh } = setup(session(1), async () => tokens(2));
    expect((await manager.fresh()).tokens.accessToken).toBe("a1");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("runs one refresh for callers that arrive together", async () => {
    const { manager, refresh, state } = setup(session(1, 0), async () => tokens(2));
    const results = await Promise.all([manager.fresh(), manager.fresh(), manager.fresh()]);
    expect(results.map((r) => r.tokens.accessToken)).toEqual(["a2", "a2", "a2"]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(state.stored?.tokens.refreshToken).toBe("r2");
  });

  it("renews a token the server refused, but not one already replaced", async () => {
    const { manager, refresh } = setup(session(1), async () => tokens(2));
    expect((await manager.fresh({ rejected: "a1" })).tokens.accessToken).toBe("a2");
    expect((await manager.fresh({ rejected: "a1" })).tokens.accessToken).toBe("a2");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("signs out when the server rejects the refresh token", async () => {
    const { manager, state } = setup(session(1, 0), async () => {
      throw new ApiError({ status: 400, code: "invalid_grant", message: "gone" });
    });
    await expect(manager.fresh()).rejects.toMatchObject({ code: "signed_out" });
    expect(state.stored).toBeNull();
    expect(await manager.current()).toBeNull();
  });

  it("stays signed in when the refresh cannot reach the server", async () => {
    const { manager, state } = setup(session(1, 0), async () => {
      throw new ApiError({ status: null, code: "network", message: "offline" });
    });
    await expect(manager.fresh()).rejects.toMatchObject({ code: "network" });
    expect(state.stored?.tokens.refreshToken).toBe("r1");
  });

  it("stays signed in when the server fails while refreshing", async () => {
    const { manager, state } = setup(session(1, 0), async () => {
      throw new ApiError({ status: 503, code: "unavailable", message: "busy" });
    });
    await expect(manager.fresh()).rejects.toMatchObject({ status: 503 });
    expect(state.stored).toEqual(session(1, 0));
  });

  it("goes on with the newest tokens when they cannot be stored, and stores them later", async () => {
    let n = 1;
    const { manager, state, refresh } = setup(session(1, 0), async () => tokens((n += 1)));
    state.full = true;
    expect((await manager.fresh()).tokens.accessToken).toBe("a2");
    expect((await manager.fresh({ rejected: "a2" })).tokens.accessToken).toBe("a3");
    expect(refresh.mock.calls.map(([used]) => used.tokens.refreshToken)).toEqual(["r1", "r2"]);
    state.full = false;
    await manager.fresh();
    expect(state.stored?.tokens.refreshToken).toBe("r3");
  });

  it("tells the screens of a sign-in, a sign-out, and a session the server ended", async () => {
    const { manager, changes } = setup(null, async () => {
      throw new ApiError({ status: 400, code: "invalid_grant", message: "gone" });
    });
    await manager.signIn(session(1));
    await manager.signOut();
    await manager.signIn(session(2));
    await manager.fresh({ rejected: "a2" }).catch(() => {});
    expect(changes).toEqual([session(1), null, session(2), null]);
  });

  it("keeps a new session when the server refuses the one before it late", async () => {
    let refuse: (error: Error) => void = () => {};
    const { manager, state, refresh } = setup(session(1, 0), () => new Promise<Tokens>((_, reject) => (refuse = reject)));
    const pending = manager.fresh();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    await manager.signIn(session(2));
    refuse(new ApiError({ status: 400, code: "invalid_grant", message: "gone" }));
    await expect(pending).rejects.toMatchObject({ code: "signed_out" });
    expect(state.stored).toEqual(session(2));
    expect(await manager.current()).toEqual(session(2));
  });

  it("reads storage again after it could not be read", async () => {
    let locked = true;
    const manager = createSessionManager({
      load: async () => {
        if (locked) throw new Error("locked");
        return session(1);
      },
      save: async () => {},
      refresh: async () => tokens(2),
      changed: () => {},
      now: () => 0,
    });
    await expect(manager.current()).rejects.toThrow("locked");
    locked = false;
    expect(await manager.current()).toEqual(session(1));
  });

  it("does not bring a signed-out session back when a slow refresh finishes", async () => {
    let finish: (value: Tokens) => void = () => {};
    const { manager, state, refresh } = setup(session(1, 0), () => new Promise<Tokens>((resolve) => (finish = resolve)));
    const pending = manager.fresh();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    await manager.signOut();
    finish(tokens(2));
    await expect(pending).rejects.toMatchObject({ code: "signed_out" });
    expect(state.stored).toBeNull();
  });
});
