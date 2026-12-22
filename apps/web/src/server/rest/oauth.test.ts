import { apiError, noteDetail, workspaceList } from "@h82/brain-api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { signedOAuthQuery } from "../../lib/auth-client.ts";
import { notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const ORIGIN = "https://brain.example";
const REDIRECT = "dev.h82.secondbrain:/oauth";
const OWNER = { email: "owner@example.com", password: "a-long-owner-password" };
const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({
  env: { APP_ORIGIN: "https://brain.example", BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret", OWNER_EMAIL: "owner@example.com", OWNER_PASSWORD: "a-long-owner-password" },
  waitUntil: () => undefined,
}));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => {} }));

const { handleRest } = await import("./handler.ts");
const { handleMcpEndpoint } = await import("../auth/mcp-endpoint.ts");
const { handleAuth } = await import("../auth/http.ts");
const { getAuth } = await import("../auth/auth.ts");
const { saveGrant } = await import("../auth/grants.ts");
const { revokeConnection } = await import("../auth/grants.ts");
const { ownerAccess } = await import("../domain/access.ts");
const { noteHistory } = await import("../domain/history.ts");

/** better-auth keeps the database it was created with, so the file shares one. */
const database = testDb();
state.db = database.db;

beforeAll(async () => {
  await database.db.insert(workspaces).values({ id: "ws_work", slug: "work", name: "Work" });
  await database.db.insert(notes).values({ id: "n_kept", workspaceId: "ws_personal", content: "kept", suggestion: { type: "new", container: { kind: "area", name: "Home", description: "", outcome: "" } } });
});

interface SignIn {
  scope?: string;
  workspaceIds?: string[] | null;
  write?: boolean;
  /** Null asks for no resource, as a client that is not ours would. */
  resource?: string | null;
}

const authPost = (path: string, body: BodyInit, headers: Record<string, string>) =>
  handleAuth(new Request(`${ORIGIN}/api/auth${path}`, { method: "POST", body, headers: { Origin: ORIGIN, ...headers } }));
const asJson = { "Content-Type": "application/json" };

/** One browser session for the file: password sign-in allows 10 tries in 15 minutes. */
let browser: ReturnType<typeof signInBrowser> | undefined;
async function signInBrowser() {
  const session = await authPost("/sign-in/email", JSON.stringify(OWNER), asJson);
  const { user } = (await session.json()) as { user: { id: string } };
  return { cookie: session.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), user };
}

/** The app's sign-in, against the real provider: register, sign in, authorize with PKCE, consent, exchange the code. */
async function signIn({ scope = "memory:read memory:write offline_access", workspaceIds = null, write = true, resource = `${ORIGIN}/mcp` }: SignIn = {}) {
  const registered = await authPost(
    "/oauth2/register",
    JSON.stringify({ client_name: "Second Brain (iPhone)", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    asJson,
  );
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const { cookie, user } = await (browser ??= signInBrowser());

  const verifier = "v".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const authorize = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope,
    state: "s",
    code_challenge: Buffer.from(digest).toString("base64url"),
    code_challenge_method: "S256",
    ...(resource ? { resource } : {}),
  }).toString();
  const consentPage = await handleAuth(new Request(authorize, { headers: { cookie, Accept: "text/html" } }));
  const consentUrl = new URL(consentPage.headers.get("location")!, ORIGIN);
  await saveGrant({ userId: user.id, clientId, clientName: "Second Brain (iPhone)", workspaceIds, defaultWorkspaceId: workspaceIds?.[0] ?? "ws_personal", canWrite: write });
  const consent = await getAuth().api.oauth2Consent({
    headers: new Headers({ cookie, Origin: ORIGIN }),
    body: { accept: true, oauth_query: signedOAuthQuery(consentUrl.search) },
  });
  const code = new URL(consent.url).searchParams.get("code")!;
  const exchanged = await authPost(
    "/oauth2/token",
    new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, ...(resource ? { resource } : {}) }),
    { "Content-Type": "application/x-www-form-urlencoded" },
  );
  const { access_token: token, refresh_token: refreshToken } = (await exchanged.json()) as { access_token: string; refresh_token: string };
  expect(token).toEqual(expect.any(String));
  return { token, refreshToken, clientId };
}

async function refresh(clientId: string, refreshToken: string) {
  const response = await authPost(
    "/oauth2/token",
    new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: `${ORIGIN}/mcp` }),
    { "Content-Type": "application/x-www-form-urlencoded" },
  );
  return { status: response.status, body: (await response.json()) as { access_token: string; refresh_token: string; error?: string } };
}

async function call(token: string, path: string, init: RequestInit = {}) {
  const response = await handleRest(new Request(`${ORIGIN}/api/v1${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } }));
  return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown> };
}

const capture = (token: string, body: object) => call(token, "/capture", { method: "POST", body: JSON.stringify(body) });

describe("REST with an OAuth access token from the app's sign-in", () => {
  it("has the grant's workspaces, default, and write permission, and records its changes as the API channel", async () => {
    const { token } = await signIn({ workspaceIds: ["ws_work"] });

    const listed = workspaceList.parse((await call(token, "/workspaces")).body);
    expect(listed).toMatchObject({ default: "ws_work", canWrite: true });
    expect(listed.workspaces.map((w) => w.slug)).toEqual(["work"]);

    const saved = await capture(token, { content: "from the phone", source: "mobile" });
    expect(saved.status).toBe(201);
    const id = saved.body.id as string;
    expect(noteDetail.parse((await call(token, `/notes/${id}`)).body).note).toMatchObject({ workspace: "work", source: "mobile" });
    expect((await noteHistory(ownerAccess("web"), id)).events.map((e) => e.actor)).toEqual(["api:Second Brain (iPhone)"]);

    expect((await capture(token, { content: "elsewhere", workspace: "personal" })).status).toBe(403);
  });

  it("is read-only when the grant or the token's scope is", async () => {
    for (const signedIn of [await signIn({ write: false }), await signIn({ scope: "memory:read offline_access" })]) {
      expect(workspaceList.parse((await call(signedIn.token, "/workspaces")).body).canWrite).toBe(false);
      const upload = new FormData();
      upload.append("file", new File(["no"], "no.txt", { type: "text/plain" }));
      const writes = [capture(signedIn.token, { content: "no" }), call(signedIn.token, "/capture/file", { method: "POST", body: upload })];
      for (const action of ["resolve", "accept-suggestion", "move", "trash", "restore"]) {
        writes.push(call(signedIn.token, `/notes/n_kept/${action}`, { method: "POST", body: JSON.stringify({ action: "done", container: null }) }));
      }
      for (const refused of await Promise.all(writes)) {
        expect(refused.status).toBe(403);
        expect(apiError.parse(refused.body).error.code).toBe("forbidden");
      }
    }
    expect(noteDetail.parse((await call((await signIn()).token, "/notes/n_kept")).body).note).toMatchObject({ container: null, done: null, trashed: false });
  });

  it("refuses a token without memory:read", async () => {
    const { token } = await signIn({ scope: "memory:write offline_access" });
    const refused = await call(token, "/workspaces");
    expect(refused.status).toBe(403);
    expect(apiError.parse(refused.body).error.code).toBe("forbidden");
    expect(refused.headers.get("www-authenticate")).toContain("insufficient_scope");
  });

  it("answers 401 once the grant is revoked", async () => {
    const { token, clientId } = await signIn();
    expect((await call(token, "/workspaces")).status).toBe(200);

    await revokeConnection(ownerAccess("web"), clientId);

    const refused = await call(token, "/workspaces");
    expect(refused.status).toBe(401);
    expect(apiError.parse(refused.body).error.code).toBe("unauthorized");
  });

  it("gives a phone that lost the answer to a refresh the same tokens again, and only for five minutes", async () => {
    const { clientId, refreshToken } = await signIn();
    const lost = await refresh(clientId, refreshToken);
    expect(lost.status).toBe(200);
    expect(lost.body.refresh_token).not.toBe(refreshToken);

    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + 4 * 60_000 });
    try {
      const again = await refresh(clientId, refreshToken);
      expect(again).toMatchObject({ status: 200, body: { access_token: lost.body.access_token, refresh_token: lost.body.refresh_token } });
      expect((await call(again.body.access_token, "/workspaces")).status).toBe(200);

      vi.setSystemTime(start + 6 * 60_000);
      expect(await refresh(clientId, refreshToken)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
      expect(await refresh(clientId, again.body.refresh_token)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the refresh token when the app signs out", async () => {
    const { clientId, refreshToken } = await signIn();
    const form = { "Content-Type": "application/x-www-form-urlencoded" };
    const revoked = await authPost("/oauth2/revoke", new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token", client_id: clientId }), form);
    expect(revoked.status).toBe(200);

    expect(await refresh(clientId, refreshToken)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
  });

  it("answers 401 for a token it cannot verify for this server", async () => {
    const { token } = await signIn();
    const [header, payload] = token.split(".");
    const unbound = await signIn({ resource: null });
    for (const bad of ["garbage", `${header}.${payload}.AAAA`, unbound.token]) {
      const refused = await call(bad, "/workspaces");
      expect(refused.status).toBe(401);
      expect(apiError.parse(refused.body).error.code).toBe("unauthorized");
    }
  });
});

describe("/mcp with the same token", () => {
  const listTools = (token: string) =>
    handleMcpEndpoint(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      ORIGIN,
    );

  it("serves the grant's tools and answers 401 with the resource metadata once revoked", async () => {
    const { token, clientId } = await signIn({ write: false });
    const served = await listTools(token);
    expect(served.status).toBe(200);
    const body = await served.text();
    expect(body).toContain('"recall"');
    expect(body).not.toContain('"remember"');

    await revokeConnection(ownerAccess("web"), clientId);

    const refused = await listTools(token);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
  });
});
