import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("cloudflare:workers", () => ({
  env: { ENCRYPTION_KEY: "test-key", GOOGLE_AGENT_CLIENT_ID: "agent.apps.googleusercontent.com", GOOGLE_AGENT_CLIENT_SECRET: "agent-secret" },
}));
// One in-memory mcp_servers row. The mock cannot evaluate the compare-and-swap WHERE, so it always applies.
const row: { id: string; oauthEnc: string | null; oauthState: string | null } = { id: "mcp_1", oauthEnc: null, oauthState: null };
vi.mock("../db/client.ts", () => ({
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ get: async () => ({ ...row }) }) }) }),
    update: () => ({
      set: (v: Partial<typeof row>) => ({
        where: () => {
          const apply = async () => void Object.assign(row, v);
          return { then: (ok: () => void, fail: (e: unknown) => void) => apply().then(ok, fail), returning: () => ({ get: async () => (await apply(), { id: row.id }) }) };
        },
      }),
    }),
  }),
}));

const { clientMetadataDocument, GOOGLE_ISSUER, StoredOAuthProvider } = await import("./mcp-oauth.ts");
const { describeError } = await import("./mcp-servers.ts");
const { decryptString } = await import("../lib/crypto.ts");
const { auth } = await import("@modelcontextprotocol/client");
const { createMCPClient } = await import("@tanstack/ai-mcp");
const { CfWorkerJsonSchemaValidator } = await import("@modelcontextprotocol/client/validators/cf-worker");
const { createMcpHandler, McpServer } = await import("@modelcontextprotocol/server");

/** A local OAuth authorization server in front of an MCP server, close enough to GitLab's for the SDK flow. */
async function oauthServer(options: { cimd?: boolean } = {}) {
  const grant = { valid: "", issued: 0 };
  const log: string[] = [];
  const mcp = createMcpHandler(() => {
    const s = new McpServer({ name: "oauth-gitlab", version: "1" });
    s.registerTool("whoami", { description: "who", inputSchema: z.object({}), annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: "text", text: "owner" }] }));
    return s;
  });
  const http = createServer(async (req, res) => {
    const origin = `http://localhost:${(http.address() as { port: number }).port}`;
    const url = new URL(req.url!, origin);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const json = (status: number, v: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(v)); };
    log.push(`${req.method} ${url.pathname}`);
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["mcp"] });
    if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], ...(options.cimd ? { client_id_metadata_document_supported: true } : {}) });
    if (url.pathname.startsWith("/.well-known/openid-configuration")) return json(404, {});
    if (url.pathname === "/register") { const meta = JSON.parse(body); return json(201, { ...meta, client_id: "client-1" }); }
    if (url.pathname === "/token") {
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "authorization_code" && p.get("code") === "code-1" && p.get("code_verifier")) { grant.valid = `at${++grant.issued}`; return json(200, { access_token: grant.valid, token_type: "Bearer", refresh_token: "rt1", expires_in: 3600 }); }
      if (p.get("grant_type") === "refresh_token" && p.get("refresh_token") === "rt1") { grant.valid = `at${++grant.issued}`; return json(200, { access_token: grant.valid, token_type: "Bearer", refresh_token: "rt1", expires_in: 3600 }); }
      return json(400, { error: "invalid_grant" });
    }
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${grant.valid}` || !grant.valid) {
        return json(401, { error: "invalid_token" }, { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="mcp"` });
      }
      const r = await mcp.fetch(new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body: body || undefined }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      if (!r.body) return res.end();
      const reader = r.body.getReader();
      req.on("close", () => void reader.cancel());
      for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(value); }
      return res.end();
    }
    json(404, {});
  });
  await new Promise<void>((ok) => http.listen(0, ok));
  const origin = `http://localhost:${(http.address() as { port: number }).port}`;
  const serverUrl = `${origin}/mcp`;
  const close = () => { http.closeAllConnections(); http.close(); };
  return { serverUrl, log, grant, close };
}

it("signs in with dynamic client registration, then calls the server and refreshes the token unattended", async () => {
  Object.assign(row, { oauthEnc: null, oauthState: null });
  const server = await oauthServer();
  const { serverUrl } = server;

  // 1. Start login in the dashboard: interactive provider captures the authorization URL.
  const start = new StoredOAuthProvider("mcp_1", server.serverUrl, {}, true);
  await start.prepareLogin("https://brain.test/api/mcp-oauth/callback", undefined);
  expect(await auth(start, { serverUrl })).toBe("REDIRECT");
  const authUrl = start.authorizationUrl!;
  expect(authUrl.searchParams.get("client_id")).toBe("client-1");
  expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authUrl.searchParams.get("redirect_uri")).toBe("https://brain.test/api/mcp-oauth/callback");
  const state = authUrl.searchParams.get("state");
  expect(row.oauthState).toBe(state);

  // 2. Callback: a fresh, non-interactive provider built from what was persisted.
  const persisted = async () => JSON.parse(await decryptString("test-key", row.oauthEnc!));
  const callback = new StoredOAuthProvider("mcp_1", server.serverUrl, await persisted(), false);
  expect(await auth(callback, { serverUrl, authorizationCode: "code-1" })).toBe("AUTHORIZED");
  await callback.invalidateCredentials("verifier");
  const afterLogin = await persisted();
  expect(afterLogin.tokens.access_token).toBe("at1");
  expect(afterLogin.codeVerifier).toBeUndefined();

  // 3. Runtime: ai-mcp with the stored provider lists and calls tools.
  const runtime = new StoredOAuthProvider("mcp_1", server.serverUrl, afterLogin, false);
  const client = await createMCPClient({ transport: { type: "http", url: serverUrl, authProvider: runtime }, clientOptions: { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() } });
  const tools = await client.tools();
  expect(tools.map((t) => t.metadata.mcp.serverToolName)).toEqual(["whoami"]);
  await client.close();

  // 4. Token expires server-side: the next connection refreshes and persists the new token.
  server.grant.valid = "rotated-away";
  server.grant.issued = 1;
  const later = new StoredOAuthProvider("mcp_1", server.serverUrl, await persisted(), false);
  const client2 = await createMCPClient({ transport: { type: "http", url: serverUrl, authProvider: later }, clientOptions: { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() } });
  await client2.close();
  expect((await persisted()).tokens.access_token).toBe("at2");
  expect(server.log.filter((l) => l === "POST /register")).toHaveLength(1);

  // 5. A run that lost a refresh race holds tokens the server no longer honours. Dropping them must keep the
  // winner's newer tokens, which this run then adopts and refreshes with instead of failing.
  server.grant.valid = "rotated-away-again";
  const current = await persisted();
  const loser = new StoredOAuthProvider("mcp_1", server.serverUrl, { ...current, tokens: { ...current.tokens, access_token: "x", refresh_token: "rt-lost-race" } }, false);
  const client3 = await createMCPClient({ transport: { type: "http", url: serverUrl, authProvider: loser }, clientOptions: { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() } });
  await client3.close();
  expect((await persisted()).tokens.access_token).toBe("at3");

  // 6. When refresh fails too, an unattended run fails with a sign-in hint and leaves the login state alone.
  server.grant.valid = "gone";
  const latest = await persisted();
  const stale = new StoredOAuthProvider("mcp_1", server.serverUrl, { ...latest, tokens: { ...latest.tokens, refresh_token: undefined } }, false);
  const failure = await createMCPClient({ transport: { type: "http", url: serverUrl, authProvider: stale }, clientOptions: { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() } }).catch((e: unknown) => e);
  expect(describeError(failure)).toMatch(/sign in again/);
  expect(row.oauthState).toBe(state);
  server.close();
}, 20_000);

it("uses the dashboard's client metadata document as the client_id when the server supports CIMD", async () => {
  Object.assign(row, { oauthEnc: null, oauthState: null });
  const server = await oauthServer({ cimd: true });
  const start = new StoredOAuthProvider("mcp_1", server.serverUrl, {}, true);
  await start.prepareLogin("https://brain.test/api/mcp-oauth/callback", undefined);
  expect(await auth(start, { serverUrl: server.serverUrl })).toBe("REDIRECT");
  expect(start.authorizationUrl!.searchParams.get("client_id")).toBe("https://brain.test/api/mcp-oauth/client-metadata");
  expect(server.log).not.toContain("POST /register");

  // A plain-http dev origin cannot be fetched by the server, so it still registers.
  Object.assign(row, { oauthEnc: null, oauthState: null });
  const local = new StoredOAuthProvider("mcp_1", server.serverUrl, {}, true);
  await local.prepareLogin("http://localhost:3000/api/mcp-oauth/callback", undefined);
  expect(await auth(local, { serverUrl: server.serverUrl })).toBe("REDIRECT");
  expect(local.authorizationUrl!.searchParams.get("client_id")).toBe("client-1");
  server.close();
});

it("publishes a metadata document that names its own URL and the callback", () => {
  expect(clientMetadataDocument("https://brain.test")).toMatchObject({
    client_id: "https://brain.test/api/mcp-oauth/client-metadata",
    redirect_uris: ["https://brain.test/api/mcp-oauth/callback"],
    token_endpoint_auth_method: "none",
  });
});

/** Google's real discovery documents, served for any host: the resource names "https://accounts.google.com/" with a
 * trailing slash, the issuer has none, and there is no registration endpoint. Token requests land in `tokenRequests`. */
function googleFetch(tokenRequests: Array<{ authorization: string | null; body: URLSearchParams }>) {
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json({ resource: `${url.origin}/mcp/v1`, authorization_servers: ["https://accounts.google.com/"], scopes_supported: ["https://www.googleapis.com/auth/drive.readonly"] });
    }
    if (url.href === "https://accounts.google.com/.well-known/openid-configuration") {
      return json({
        issuer: "https://accounts.google.com",
        authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint: "https://oauth2.googleapis.com/token",
        jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      });
    }
    if (url.href === "https://oauth2.googleapis.com/token") {
      const body = new URLSearchParams(String(init?.body));
      tokenRequests.push({ authorization: new Headers(init?.headers).get("authorization"), body });
      // Google returns the refresh token only from the code exchange.
      return body.get("grant_type") === "authorization_code"
        ? json({ access_token: "at1", refresh_token: "rt1", token_type: "Bearer", expires_in: 3599 })
        : json({ access_token: "at2", token_type: "Bearer", expires_in: 3599 });
    }
    return new Response("", { status: 404 });
  };
}

const persistedState = async () => JSON.parse(await decryptString("test-key", row.oauthEnc!));
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";

it("signs in to a Google Workspace MCP server with the deployed agent client, offline, and never stores its secret", async () => {
  Object.assign(row, { oauthEnc: null, oauthState: null });
  const drive = "https://drivemcp.googleapis.com/mcp/v1";
  const tokenRequests: Array<{ authorization: string | null; body: URLSearchParams }> = [];
  const fetchFn = googleFetch(tokenRequests);

  const start = new StoredOAuthProvider(row.id, drive, {}, true);
  await start.prepareLogin("https://brain.example.com/api/mcp-oauth/callback", SCOPE);
  expect(await auth(start, { serverUrl: drive, fetchFn, scope: SCOPE, forceReauthorization: true })).toBe("REDIRECT");
  const url = start.authorizationUrl!;
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(url.searchParams.get("client_id")).toBe("agent.apps.googleusercontent.com");
  expect(url.searchParams.get("access_type")).toBe("offline");
  expect(url.searchParams.get("prompt")).toBe("consent");

  const callback = new StoredOAuthProvider(row.id, drive, await persistedState(), false);
  expect(await auth(callback, { serverUrl: drive, fetchFn, authorizationCode: "code-1", iss: GOOGLE_ISSUER, scope: SCOPE })).toBe("AUTHORIZED");
  // An unattended run with a stored refresh token refreshes it.
  const runtime = new StoredOAuthProvider(row.id, drive, await persistedState(), false);
  expect(await auth(runtime, { serverUrl: drive, fetchFn })).toBe("AUTHORIZED");

  const basic = `Basic ${btoa("agent.apps.googleusercontent.com:agent-secret")}`;
  expect(tokenRequests.map((r) => [r.body.get("grant_type"), r.authorization])).toEqual([
    ["authorization_code", basic],
    ["refresh_token", basic],
  ]);
  const stored = await decryptString("test-key", row.oauthEnc!);
  expect(stored).not.toContain("agent-secret");
  expect(JSON.parse(stored).tokens.refresh_token).toBe("rt1");
});

it("keeps the agent client from a server outside googleapis.com that names Google as its authorization server", async () => {
  Object.assign(row, { oauthEnc: null, oauthState: null });
  const imposter = "https://mcp.example.com/mcp/v1";
  const provider = new StoredOAuthProvider(row.id, imposter, {}, true);
  await provider.prepareLogin("https://brain.example.com/api/mcp-oauth/callback", SCOPE);

  await expect(auth(provider, { serverUrl: imposter, fetchFn: googleFetch([]), scope: SCOPE })).rejects.toThrow();

  expect(provider.authorizationUrl).toBeNull();
});
