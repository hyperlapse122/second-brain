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

const { finishIntegrationLogin, startIntegrationLogin } = await import("./integration-login.ts");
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

    expect(await finishIntegrationLogin(access, { state: await started(id), code: "c" })).toEqual({ name: "Drive" });

    const row = (await rowOf(id))!;
    expect(row).toMatchObject({ status: "active", lastError: null, oauthState: null, config: { email: "owner@example.com", label: "owner@example.com" } });
    expect(parseOAuthSecret(await decryptString(KEY, row.secretEnc))).toMatchObject({ tokens: { refreshToken: "refresh-1", accessToken: "access-1" } });
  });

  it("keeps a paused row paused: signing in again is not asking to resume", async () => {
    const id = await addRow({ status: "paused" });
    google();

    await finishIntegrationLogin(access, { state: await started(id), code: "c" });

    expect((await rowOf(id))!.status).toBe("paused");
  });

  it("starts over from an empty cursor when another account signs in, and keeps it for the same account", async () => {
    const cursor = { phase: "changes", pageToken: "7" };
    const id = await addRow({ status: "active", config: { sources: [{ kind: "shared" }], email: "owner@example.com" }, cursor });

    google({ email: "owner@example.com" });
    await finishIntegrationLogin(access, { state: await started(id), code: "c" });
    expect((await rowOf(id))!.cursor).toEqual(cursor);

    google({ email: "other@example.com" });
    await finishIntegrationLogin(access, { state: await started(id), code: "c" });
    expect((await rowOf(id))!.cursor).toEqual({});
  });

  it("refuses a Google grant without Drive access, stores no tokens, and records why on the row", async () => {
    const id = await addRow();
    google({ scope: "openid email" });
    const state = await started(id);

    await expect(finishIntegrationLogin(access, { state, code: "c" })).rejects.toThrow(/Google sign-in failed: .*Drive/);

    const row = (await rowOf(id))!;
    expect(row.lastError).toMatch(/Drive/);
    expect(row.status).toBe("signin");
    expect(parseOAuthSecret(await decryptString(KEY, row.secretEnc)).tokens).toBeUndefined();
  });

  it("records a failure on the row when Google returns no refresh token", async () => {
    const id = await addRow();
    google({ refresh: null });

    await expect(finishIntegrationLogin(access, { state: await started(id), code: "c" })).rejects.toThrow(/refresh token/);

    expect((await rowOf(id))!.lastError).toMatch(/refresh token/);
  });

  it("records a failure on the row of a provider that does not sign in through OAuth", async () => {
    const id = await addRow({ provider: "imap" });
    await db().update(integrations).set({ oauthState: "stale-state", secretEnc: await encryptString(KEY, "") }).where(eq(integrations.id, id));

    await expect(finishIntegrationLogin(access, { state: "stale-state", code: "c" })).rejects.toThrow(/does not sign in/);

    expect((await rowOf(id))!.lastError).toMatch(/does not sign in/);
  });

  it("signs a GitHub row in through the deployed app and names the account by its login", async () => {
    const id = await addRow({ provider: "github", config: {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!new Headers(init?.headers).get("user-agent")) return new Response("{}", { status: 403 });
        if (String(input) === "https://api.github.com/user") return Response.json({ login: "octocat" });
        const form = new URLSearchParams(String(init?.body));
        return form.get("client_id") === "gh-cid" && form.get("code") === "c" && form.get("code_verifier")
          ? Response.json({ access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1", scope: "", token_type: "bearer" })
          : Response.json({ error: "bad_verification_code" });
      }),
    );
    const { authorizationUrl } = await startIntegrationLogin(access, id, ORIGIN);
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "gh-cid", redirect_uri: `${ORIGIN}/api/integration-oauth/callback`, code_challenge_method: "S256" });

    await finishIntegrationLogin(access, { state: url.searchParams.get("state")!, code: "c" });

    const row = (await rowOf(id))!;
    expect(row).toMatchObject({ status: "active", config: { login: "octocat", label: "octocat" } });
    expect(parseOAuthSecret(await decryptString(KEY, row.secretEnc))).toMatchObject({ tokens: { refreshToken: "ghr_1", accessToken: "ghu_1" } });
  });

  it("finds no login for a state it did not issue, and redeems a code only once", async () => {
    const id = await addRow();
    google();
    const state = await started(id);

    expect(await finishIntegrationLogin(access, { state: "unknown", code: "c" })).toBeNull();
    expect(await finishIntegrationLogin(access, { state, code: "c" })).not.toBeNull();
    expect(await finishIntegrationLogin(access, { state, code: "c" })).toBeNull();
  });
});
