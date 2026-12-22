import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ownerAccess } from "../domain/access.ts";
import { integrations, workspaces } from "../db/schema.ts";
import { encryptString } from "../lib/crypto.ts";
import { testDb } from "../db/test-sqlite.ts";

const KEY = "test-key";
const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", GH_APP_CLIENT_ID: "gh-cid", GH_APP_CLIENT_SECRET: "gh-secret" } }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));

const { finishLogin, startIntegrationLogin } = await import("./integration-login.ts");
const { parseOAuthSecret } = await import("./oauth.ts");
const { decryptString } = await import("../lib/crypto.ts");

const access = ownerAccess("web");
const ORIGIN = "https://brain.example";
const DRIVE = "https://www.googleapis.com/auth/drive.readonly";

let store: ReturnType<typeof testDb>;
const db = () => store.db;

beforeEach(async () => {
  store = testDb();
  database.current = store.db;
  await db().insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
});
afterEach(() => vi.unstubAllGlobals());

async function addRow(row: { id?: string; provider?: "google" | "m365" | "imap" | "github"; status?: "active" | "paused" | "signin"; config?: Record<string, unknown>; cursor?: Record<string, unknown> } = {}) {
  const id = row.id ?? "int_1";
  await db()
    .insert(integrations)
    .values({ id, provider: row.provider ?? "google", name: "Drive", workspaceId: "ws_1", secretEnc: "", status: row.status ?? "signin", config: row.config ?? { sources: [{ kind: "shared" }] }, cursor: row.cursor ?? {} });
  return id;
}

const rowOf = (id: string) => db().select().from(integrations).where(eq(integrations.id, id)).get();

/** What Google answers: the token endpoint with these scopes, and the userinfo for this account. */
function google({ scope = `openid email ${DRIVE}`, refresh = "refresh-1", email = "owner@example.com" }: { scope?: string; refresh?: string | null; email?: string } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "access-1", expires_in: 3600, scope, ...(refresh ? { refresh_token: refresh } : {}) });
      if (url.host === "openidconnect.googleapis.com") return Response.json({ email });
      return new Response("{}", { status: 404 });
    }),
  );
}

/** Starts the login for a row, as the owner's click does, and returns the state the callback would carry. */
async function started(id: string) {
  const { authorizationUrl } = await startIntegrationLogin(access, id, ORIGIN);
  return new URL(authorizationUrl).searchParams.get("state")!;
}

describe("signing in", () => {
  it("stores the tokens, names the account, and activates a row that was waiting for sign-in", async () => {
    const id = await addRow();
    google();

    expect(await finishLogin(access, { state: await started(id), code: "c" })).toEqual({ name: "Drive" });

    const row = (await rowOf(id))!;
    expect(row).toMatchObject({ status: "active", lastError: null, oauthState: null, config: { email: "owner@example.com", label: "owner@example.com" } });
    expect(parseOAuthSecret(await decryptString(KEY, row.secretEnc))).toMatchObject({ tokens: { refreshToken: "refresh-1", accessToken: "access-1" } });
  });

  it("keeps a paused row paused: signing in again is not asking to resume", async () => {
    const id = await addRow({ status: "paused" });
    google();

    await finishLogin(access, { state: await started(id), code: "c" });

    expect((await rowOf(id))!.status).toBe("paused");
  });

  it("starts over from an empty cursor when another account signs in, and keeps it for the same account", async () => {
    const cursor = { phase: "changes", pageToken: "7" };
    const id = await addRow({ status: "active", config: { sources: [{ kind: "shared" }], email: "owner@example.com" }, cursor });

    google({ email: "owner@example.com" });
    await finishLogin(access, { state: await started(id), code: "c" });
    expect((await rowOf(id))!.cursor).toEqual(cursor);

    google({ email: "other@example.com" });
    await finishLogin(access, { state: await started(id), code: "c" });
    expect((await rowOf(id))!.cursor).toEqual({});
  });

  it("refuses a Google grant without Drive access, stores no tokens, and records why on the row", async () => {
    const id = await addRow();
    google({ scope: "openid email" });
    const state = await started(id);

    await expect(finishLogin(access, { state, code: "c" })).rejects.toThrow(/Google sign-in failed: .*Drive/);

    const row = (await rowOf(id))!;
    expect(row.lastError).toMatch(/Drive/);
    expect(row.status).toBe("signin");
    expect(parseOAuthSecret(await decryptString(KEY, row.secretEnc)).tokens).toBeUndefined();
  });

  it("records a failure on the row when Google returns no refresh token", async () => {
    const id = await addRow();
    google({ refresh: null });

    await expect(finishLogin(access, { state: await started(id), code: "c" })).rejects.toThrow(/refresh token/);

    expect((await rowOf(id))!.lastError).toMatch(/refresh token/);
  });

  it("records a failure on the row of a provider that does not sign in through OAuth", async () => {
    const id = await addRow({ provider: "imap" });
    await db().update(integrations).set({ oauthState: "stale-state", secretEnc: await encryptString(KEY, "") }).where(eq(integrations.id, id));

    await expect(finishLogin(access, { state: "stale-state", code: "c" })).rejects.toThrow(/does not sign in/);

    expect((await rowOf(id))!.lastError).toMatch(/does not sign in/);
  });

  it("finishes a second sign-in that started while the first redeemed its code", async () => {
    const id = await addRow();
    google();
    const answer = fetch;
    let second = "";
    const first = await started(id);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (!second) second = await started(id);
      return answer(input);
    });

    expect(await finishLogin(access, { state: first, code: "c" })).toEqual({ name: "Drive" });
    expect(await finishLogin(access, { state: second, code: "c" })).toEqual({ name: "Drive" });

    expect(await rowOf(id)).toMatchObject({ status: "active", lastError: null });
  });

  it("finds no login for a state it did not issue, and redeems a code only once", async () => {
    const id = await addRow();
    google();
    const state = await started(id);

    expect(await finishLogin(access, { state: "unknown", code: "c" })).toBeNull();
    expect(await finishLogin(access, { state, code: "c" })).not.toBeNull();
    expect(await finishLogin(access, { state, code: "c" })).toBeNull();
  });
});

describe("sign-ins of one row that overlap", () => {
  /** Google with one account per code: the code "a" signs in a@example.com with the refresh token "refresh-a". `redeeming` runs while a code is redeemed. */
  function accounts(redeeming: (code: string) => Promise<void>) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).host === "openidconnect.googleapis.com") {
        const token = new Headers(init?.headers).get("authorization")!.replace("Bearer access-", "");
        return Response.json({ email: `${token}@example.com` });
      }
      const code = new URLSearchParams(String(init?.body)).get("code")!;
      await redeeming(code);
      if (code === "refused") return Response.json({ error: "invalid_request" }, { status: 400 });
      return Response.json({ access_token: `access-${code}`, refresh_token: `refresh-${code}`, expires_in: 3600, scope: `openid email ${DRIVE}` });
    });
  }

  /** Finishes the sign-in "a" while "b", started as "a" redeemed its code, finishes ahead of the query `at` that "a" makes after that. False when "a" makes fewer. */
  async function finishInside(id: string, at: number): Promise<boolean> {
    let second = "";
    let queries = 0;
    let inside = false;
    accounts(async (code) => {
      if (code !== "a") return;
      second = await started(id);
      store.hooks.beforeQuery = async () => {
        if (queries++ !== at) return;
        store.hooks.beforeQuery = undefined;
        inside = true;
        await finishLogin(access, { state: second, code: "b" });
      };
    });
    await finishLogin(access, { state: await started(id), code: "a" });
    store.hooks.beforeQuery = undefined;
    return inside;
  }

  it("names the account whose tokens it stored, wherever the other callback finishes", async () => {
    const seen: string[] = [];
    for (let at = 0; ; at++) {
      const id = await addRow({ id: `int_${at}`, status: "active", config: { sources: [{ kind: "shared" }], email: "b@example.com" }, cursor: { pageToken: "7" } });
      if (!(await finishInside(id, at))) break;
      const row = (await rowOf(id))!;
      const stored = parseOAuthSecret(await decryptString(KEY, row.secretEnc)).tokens!.refreshToken;
      seen.push(`${stored} as ${String(row.config.email)}, ${String(row.config.label)}`);
      expect(row.config.sources).toEqual([{ kind: "shared" }]);
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((s) => s !== "refresh-a as a@example.com, a@example.com" && s !== "refresh-b as b@example.com, b@example.com")).toEqual([]);
  });

  it("starts over from an empty cursor when the other callback changed the account first", async () => {
    const id = await addRow({ status: "active", config: { email: "a@example.com" }, cursor: { pageToken: "a" } });
    accounts(async (code) => {
      if (code !== "a") return;
      await finishLogin(access, { state: await started(id), code: "b" });
      expect((await rowOf(id))!.cursor).toEqual({});
      await db().update(integrations).set({ cursor: { pageToken: "b" } }).where(eq(integrations.id, id));
    });

    await finishLogin(access, { state: await started(id), code: "a" });

    const row = (await rowOf(id))!;
    expect(row.config.email).toBe("a@example.com");
    expect(row.cursor).toEqual({});
  });

  it("leaves no error on a row that a newer sign-in put to work", async () => {
    const id = await addRow();
    accounts(async (code) => {
      if (code === "refused") await finishLogin(access, { state: await started(id), code: "b" });
    });

    await expect(finishLogin(access, { state: await started(id), code: "refused" })).rejects.toThrow(/invalid_request/);

    expect(await rowOf(id)).toMatchObject({ status: "active", lastError: null, config: { email: "b@example.com" } });
  });

  it("records why a sign-in failed when a newer one has only started", async () => {
    const id = await addRow();
    accounts(async () => void (await started(id)));

    await expect(finishLogin(access, { state: await started(id), code: "refused" })).rejects.toThrow(/invalid_request/);

    expect(await rowOf(id)).toMatchObject({ status: "signin", lastError: expect.stringMatching(/invalid_request/) });
  });

  it("keeps a pause and a settings change made while the code was redeemed, and the cursor of a row that named no account", async () => {
    const id = await addRow({ status: "active", cursor: { pageToken: "7" } });
    const sources = [{ kind: "folder", id: "f1" }];
    accounts(async () => void (await db().update(integrations).set({ status: "paused", config: { sources } }).where(eq(integrations.id, id))));

    await finishLogin(access, { state: await started(id), code: "a" });

    expect(await rowOf(id)).toMatchObject({ status: "paused", config: { sources, email: "a@example.com" }, cursor: { pageToken: "7" } });
  });
});
