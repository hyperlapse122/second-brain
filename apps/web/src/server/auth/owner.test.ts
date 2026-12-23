import { describe, expect, it } from "vitest";
import { convergeOwner, passwordFingerprint, type AppliedPasswordStore } from "./owner.ts";

const SECRET = "test-secret";
const EMAIL = "owner@example.com";

/** An in-memory stand-in for better-auth's adapter and hasher, enough to observe what the owner sees. */
function fakeAuth() {
  const state = {
    user: null as { id: string; email: string } | null,
    hash: null as string | null,
    sessions: 0,
    applied: null as string | null,
  };
  const ctx = {
    secret: SECRET,
    password: {
      hash: async (p: string) => `h:${p}`,
      verify: async ({ hash, password }: { hash: string; password: string }) => hash === `h:${password}`,
    },
    internalAdapter: {
      findUserByEmail: async (email: string) => (state.user?.email === email ? { user: state.user, accounts: [] } : null),
      listUsers: async () => (state.user ? [state.user] : []),
      updateUser: async (_id: string, data: { email: string }) => (state.user = { ...state.user!, ...data }),
      createUser: async (data: { email: string }) => (state.user = { id: "u1", email: data.email }),
      findCredentialAccount: async () => (state.hash === null ? null : { password: state.hash }),
    },
  };
  const store: AppliedPasswordStore = {
    createCredential: async (_id, hash) => { state.hash ??= hash; },
    rotateCredential: async (_id, previous, hash) => {
      if (state.hash !== previous) return false;
      state.hash = hash;
      state.sessions = 0;
      return true;
    },
    read: async () => state.applied,
    write: async (fp) => {
      state.applied = fp;
    },
  };
  const converge = (password: string) => convergeOwner(ctx as never, { email: EMAIL, password }, store);
  return { state, converge, store };
}

describe("convergeOwner", () => {
  it("does not record a rotation that lost to an unrelated password change", async () => {
    const { state, converge, store } = fakeAuth();
    await converge("initial");
    store.rotateCredential = async () => {
      state.hash = "h:unrelated";
      return false;
    };
    await expect(converge("rotated")).rejects.toThrow("Owner credential changed");
    expect(state.applied).toBe(await passwordFingerprint(SECRET, "initial"));
  });

  it("creates the owner with OWNER_PASSWORD and records its fingerprint, never the password", async () => {
    const { state, converge } = fakeAuth();
    await converge("bootstrap-password");
    expect(state.user?.email).toBe(EMAIL);
    expect(state.hash).toBe("h:bootstrap-password");
    expect(state.applied).toBe(await passwordFingerprint(SECRET, "bootstrap-password"));
    expect(state.applied).not.toContain("bootstrap-password");
  });

  it("keeps a password changed in the dashboard across restarts", async () => {
    const { state, converge } = fakeAuth();
    await converge("bootstrap-password");
    state.hash = "h:changed-in-the-ui";
    state.sessions = 2;
    await converge("bootstrap-password");
    expect(state.hash).toBe("h:changed-in-the-ui");
    expect(state.sessions).toBe(2);
  });

  it("resets the password and signs every session out when OWNER_PASSWORD is rotated", async () => {
    const { state, converge } = fakeAuth();
    await converge("bootstrap-password");
    state.hash = "h:forgotten";
    state.sessions = 2;
    await converge("rotated-password");
    expect(state.hash).toBe("h:rotated-password");
    expect(state.sessions).toBe(0);
    expect(state.applied).toBe(await passwordFingerprint(SECRET, "rotated-password"));
  });

  it("adopts a credential from before fingerprints without signing anyone out", async () => {
    const { state, converge } = fakeAuth();
    state.user = { id: "u1", email: EMAIL };
    state.hash = "h:bootstrap-password";
    state.sessions = 1;
    await converge("bootstrap-password");
    expect(state.sessions).toBe(1);
    expect(state.applied).toBe(await passwordFingerprint(SECRET, "bootstrap-password"));
  });
});
