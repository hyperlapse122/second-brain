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
