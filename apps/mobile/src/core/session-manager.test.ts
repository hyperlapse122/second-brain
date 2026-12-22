import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import type { Tokens } from "./oauth";
import { createSessionManager, type Session, type SessionDeps } from "./session-manager";

const tokens = (n: number, expiresAt = 1_000_000): Tokens => ({ accessToken: `a${n}`, refreshToken: `r${n}`, expiresAt });
const session = (n: number, expiresAt?: number): Session => ({ origin: "https://b.example", clientId: "c", tokens: tokens(n, expiresAt) });

function setup(stored: Session | null, refresh: SessionDeps["refresh"]) {
  const state = { stored };
  const spy = vi.fn(refresh);
  const manager = createSessionManager({
    load: async () => state.stored,
    save: async (next) => {
      state.stored = next;
    },
    refresh: spy,
    changed: () => {},
    now: () => 0,
  });
  return { manager, state, refresh: spy };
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

  it("does not bring a signed-out session back when a slow refresh finishes", async () => {
    let finish: (value: Tokens) => void = () => {};
    const { manager, state } = setup(session(1, 0), () => new Promise<Tokens>((resolve) => (finish = resolve)));
    const pending = manager.fresh();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await manager.signOut();
    finish(tokens(2));
    await expect(pending).rejects.toMatchObject({ code: "signed_out" });
    expect(state.stored).toBeNull();
  });
});
