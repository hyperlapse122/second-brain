import { env } from "cloudflare:workers";
import type { MCPToolSource } from "@tanstack/ai";
import { asc, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { mcpServers, type McpServer } from "../db/schema.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import { newId } from "../lib/ids.ts";
import { CLIENT_METADATA_PATH, GOOGLE_ISSUER, isGoogleWorkspaceServer, OAUTH_CALLBACK_PATH, readOAuthState, StoredOAuthProvider } from "./mcp-oauth.ts";

const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;

export interface McpToolInfo {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
}

export type McpServerView = Omit<McpServer, "headersEnc" | "oauthEnc" | "oauthState"> & {
  headerNames: string[];
  /** False for an OAuth server whose login has not finished or has expired. */
  authorized: boolean;
  /** How the brain identifies itself to an OAuth server: a metadata document URL (CIMD) or a registered client (DCR). */
  clientRegistration: "cimd" | "dcr" | null;
};

/** How the brain reaches a server for one connection. */
type Credentials = { headers: Record<string, string> } | { authProvider: StoredOAuthProvider };

const assertManage = (access: Access) => assertFullAccess(access, "manage MCP servers");

/** The tool-name prefix the model sees, such as `gitlab_get_issue`. */
export function serverPrefix(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 20) || "mcp"
  );
}

async function readHeaders(row: Pick<McpServer, "headersEnc">): Promise<Record<string, string>> {
  return row.headersEnc ? (JSON.parse(await decryptString(env.ENCRYPTION_KEY, row.headersEnc)) as Record<string, string>) : {};
}

async function view(row: McpServer): Promise<McpServerView> {
  const { headersEnc: _headers, oauthEnc: _oauth, oauthState: _state, ...rest } = row;
  const oauth = await readOAuthState(row);
  const clientId = oauth.clientInformation?.client_id;
  return {
    ...rest,
    headerNames: Object.keys(await readHeaders(row)),
    authorized: row.authKind === "headers" || Boolean(oauth.tokens),
    clientRegistration: !clientId ? null : clientId.endsWith(CLIENT_METADATA_PATH) && URL.canParse(clientId) ? "cimd" : "dcr",
  };
}

async function credentials(row: McpServer): Promise<Credentials> {
  if (row.authKind === "headers") return { headers: await readHeaders(row) };
  return { authProvider: new StoredOAuthProvider(row.id, row.url, await readOAuthState(row), false) };
}

function parseServerUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalid("The MCP server URL is not a URL");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    throw invalid("The MCP server must use https");
  }
  return url.href;
}

function parseHeaders(headers: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.trim();
    if (!key) continue;
    if (!/^[A-Za-z0-9-]{1,64}$/.test(key)) throw invalid(`"${key}" is not a valid header name`);
    clean[key] = value.trim();
  }
  return clean;
}

async function connect(url: string, auth: Credentials, allowed?: readonly string[], prefix?: string) {
  const [{ createMCPClient }, { CfWorkerJsonSchemaValidator }] = await Promise.all([
    import("@tanstack/ai-mcp"),
    import("@modelcontextprotocol/client/validators/cf-worker"),
  ]);
  return createMCPClient({
    transport: { type: "http", url, ...auth },
    name: "second-brain",
    ...(prefix ? { prefix } : {}),
    // A predicate, not a name list: a list throws when the server drops a tool, which would take every tool down.
    ...(allowed ? { toolFilter: (tool: { name: string }) => allowed.includes(tool.name) } : {}),
    clientOptions: { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    requestOptions: { timeout: CALL_TIMEOUT_MS },
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  });
}

async function discoverTools(url: string, auth: Credentials): Promise<McpToolInfo[]> {
  const client = await connect(url, auth);
  try {
    const tools = await client.tools();
    return tools.map((t) => ({
      name: t.metadata.mcp.serverToolName,
      title: t.metadata.mcp.title,
      description: (t.description ?? "").slice(0, 300),
      readOnly: t.metadata.mcp.annotations?.readOnlyHint === true,
    }));
  } finally {
    await client.close();
  }
}

export async function listMcpServers(access: Access): Promise<McpServerView[]> {
  assertManage(access);
  const rows = await db().select().from(mcpServers).orderBy(asc(mcpServers.createdAt));
  return Promise.all(rows.map(view));
}

export type NewMcpServer = { name: string; url: string } & (
  | { auth: "headers"; headers: Record<string, string> }
  | { auth: "oauth"; scope?: string }
);

export interface CreatedMcpServer {
  server: McpServerView;
  tools: McpToolInfo[];
  /** Set for an OAuth server: send the owner's browser here to sign in. */
  authorizationUrl: string | null;
}

const readOnlyNames = (tools: readonly McpToolInfo[]) => tools.filter((t) => t.readOnly).map((t) => t.name);
/** The MCP client wraps failures ("Failed to connect"), so the useful reason, such as an expired login, sits in `cause`. */
export function describeError(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error; e !== undefined && e !== null; e = e instanceof Error ? e.cause : undefined) {
    const text = e instanceof Error ? e.message : String(e);
    if (text && !parts.includes(text)) parts.push(text);
    if (!(e instanceof Error)) break;
  }
  return parts.join(": ").slice(0, 300);
}

const message = describeError;

/**
 * Header servers are connected once to prove the URL and credentials work. OAuth servers are stored first and
 * finish in the owner's browser. Either way only the read-only tools start allowed.
 */
export async function createMcpServer(access: Access, input: NewMcpServer, origin: string): Promise<CreatedMcpServer> {
  assertManage(access);
  const url = parseServerUrl(input.url);
  const name = input.name.trim() || new URL(url).hostname;
  // Tool names carry the prefix, and two servers with one prefix would collide and fail every run that loads both.
  const taken = (await db().select({ name: mcpServers.name }).from(mcpServers)).find((r) => serverPrefix(r.name) === serverPrefix(name));
  if (taken) throw invalid(`"${name}" clashes with the MCP server "${taken.name}"; choose a more distinct name`);

  if (input.auth === "oauth") {
    const row = await db()
      .insert(mcpServers)
      .values({ id: newId("mcp"), name, url, authKind: "oauth", allowedTools: [] })
      .returning()
      .get();
    try {
      return await startMcpLogin(access, row.id, origin, input.scope?.trim() || undefined);
    } catch (error) {
      // A server that never got a login is not worth keeping; it would only block a retry under the same name.
      await db().delete(mcpServers).where(eq(mcpServers.id, row.id));
      throw error;
    }
  }

  const headers = parseHeaders(input.headers);
  const tools = await discoverTools(url, { headers }).catch((error: unknown) => {
    const hint = /\b401\b|unauthori[sz]ed/i.test(message(error)) ? " The server may need an OAuth login instead of a header token." : "";
    throw invalid(`Could not connect to the MCP server: ${message(error)}${hint}`);
  });
  const row = await db()
    .insert(mcpServers)
    .values({
      id: newId("mcp"),
      name,
      url,
      headersEnc: Object.keys(headers).length ? await encryptString(env.ENCRYPTION_KEY, JSON.stringify(headers)) : null,
      allowedTools: readOnlyNames(tools),
      lastCheckedAt: Date.now(),
    })
    .returning()
    .get();
  return { server: await view(row), tools, authorizationUrl: null };
}

/**
 * Starts (or restarts) an OAuth login: discovery, dynamic client registration when needed, and PKCE. The redirect
 * URI follows the dashboard origin the owner is on, so a registration made for another origin is dropped.
 */
export async function startMcpLogin(access: Access, id: string, origin: string, scope?: string): Promise<CreatedMcpServer> {
  assertManage(access);
  const row = await loadServer(id);
  if (row.authKind !== "oauth") throw invalid("This MCP server signs in with headers, not OAuth");
  const state = await readOAuthState(row);
  const provider = new StoredOAuthProvider(row.id, row.url, state, true);
  const { auth } = await import("@modelcontextprotocol/client");
  try {
    await provider.prepareLogin(new URL(OAUTH_CALLBACK_PATH, origin).href, scope ?? (state.scope ? undefined : await googleReadOnlyScope(row.url)));
    // Forced, so 다시 로그인 really asks again (another account, new scopes) instead of quietly refreshing.
    const result = await auth(provider, { serverUrl: row.url, forceReauthorization: true, ...(provider.scope ? { scope: provider.scope } : {}) });
    if (result === "REDIRECT" && provider.authorizationUrl) {
      // The URL comes from the remote server's metadata, and the dashboard navigates to it.
      if (!/^https?:$/.test(provider.authorizationUrl.protocol)) throw new Error("The authorization server gave a non-web sign-in URL");
      return { server: await view(await loadServer(id)), tools: [], authorizationUrl: provider.authorizationUrl.href };
    }
    return { ...(await afterLogin(id)), authorizationUrl: null };
  } catch (error) {
    await db().update(mcpServers).set({ lastError: message(error), lastCheckedAt: Date.now() }).where(eq(mcpServers.id, id));
    throw invalid(`Could not start the OAuth login: ${message(error)}`);
  }
}

/**
 * With no scope named, the SDK asks for every scope a server lists, and a Google Workspace server lists full Drive
 * access. Ask a Google server for its read-only scopes instead; the brain only reads.
 */
async function googleReadOnlyScope(url: string): Promise<string | undefined> {
  if (!isGoogleWorkspaceServer(url)) return undefined;
  const { discoverOAuthProtectedResourceMetadata } = await import("@modelcontextprotocol/client");
  const metadata = await discoverOAuthProtectedResourceMetadata(url).catch(() => undefined);
  if (!metadata?.authorization_servers?.some((s) => URL.parse(s)?.origin === GOOGLE_ISSUER)) return undefined;
  const readOnly = metadata.scopes_supported?.filter((s) => s.endsWith(".readonly")) ?? [];
  return readOnly.length ? readOnly.join(" ") : undefined;
}

/**
 * The OAuth callback: trades the code for tokens, then lists tools so the read-only ones start allowed.
 * Returns null when the state matches no login in progress (stale, or already used).
 */
export async function finishMcpLogin(access: Access, input: { state: string; code: string; iss?: string }): Promise<McpServerView | null> {
  assertManage(access);
  // One statement claims the state, so a duplicated callback cannot exchange the same code twice.
  const row = await db().update(mcpServers).set({ oauthState: null }).where(eq(mcpServers.oauthState, input.state)).returning().get();
  if (!row) return null;
  const state = await readOAuthState(row);
  const provider = new StoredOAuthProvider(row.id, row.url, state, false);
  const { auth } = await import("@modelcontextprotocol/client");
  try {
    await auth(provider, {
      serverUrl: row.url,
      authorizationCode: input.code,
      ...(input.iss ? { iss: input.iss } : {}),
      ...(state.scope ? { scope: state.scope } : {}),
    });
    await provider.invalidateCredentials("verifier");
    return (await afterLogin(row.id)).server;
  } catch (error) {
    // The callback page shows only a fixed message, so the reason has to be on the server row.
    await db().update(mcpServers).set({ lastError: message(error), lastCheckedAt: Date.now() }).where(eq(mcpServers.id, row.id));
    throw invalid(`The OAuth login failed: ${message(error)}`);
  }
}

async function afterLogin(id: string): Promise<{ server: McpServerView; tools: McpToolInfo[] }> {
  const row = await loadServer(id);
  const tools = await discoverTools(row.url, await credentials(row));
  const updated = await db()
    .update(mcpServers)
    .set({
      lastError: null,
      lastCheckedAt: Date.now(),
      ...(row.allowedTools.length === 0 ? { allowedTools: readOnlyNames(tools) } : {}),
    })
    .where(eq(mcpServers.id, id))
    .returning()
    .get();
  return { server: await view(updated), tools };
}

async function loadServer(id: string): Promise<McpServer> {
  const row = await db().select().from(mcpServers).where(eq(mcpServers.id, id)).get();
  if (!row) throw notFound(`MCP server ${id}`);
  return row;
}

/** Lists the server's tools now, and records whether it answered. */
export async function inspectMcpServer(access: Access, id: string): Promise<{ server: McpServerView; tools: McpToolInfo[]; error?: string }> {
  assertManage(access);
  const row = await loadServer(id);
  try {
    const tools = await discoverTools(row.url, await credentials(row));
    const updated = await db().update(mcpServers).set({ lastError: null, lastCheckedAt: Date.now() }).where(eq(mcpServers.id, id)).returning().get();
    return { server: await view(updated), tools };
  } catch (error) {
    const text = message(error);
    const updated = await db().update(mcpServers).set({ lastError: text, lastCheckedAt: Date.now() }).where(eq(mcpServers.id, id)).returning().get();
    return { server: await view(updated), tools: [], error: text };
  }
}

export interface McpServerPatch {
  enabled?: boolean;
  allowedTools?: string[];
  workspaces?: string[] | null;
}

export async function updateMcpServer(access: Access, id: string, patch: McpServerPatch): Promise<McpServerView> {
  assertManage(access);
  await loadServer(id);
  const workspaceIds =
    patch.workspaces === undefined
      ? undefined
      : patch.workspaces === null
        ? null
        : await Promise.all(patch.workspaces.map(async (w) => (await resolveWorkspace(access, w, "read")).id));
  const row = await db()
    .update(mcpServers)
    .set({
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.allowedTools ? { allowedTools: [...new Set(patch.allowedTools)].slice(0, 100) } : {}),
      ...(workspaceIds !== undefined ? { workspaceIds } : {}),
    })
    .where(eq(mcpServers.id, id))
    .returning()
    .get();
  return view(row);
}

export async function deleteMcpServer(access: Access, id: string): Promise<void> {
  assertManage(access);
  await db().delete(mcpServers).where(eq(mcpServers.id, id));
}

/**
 * Connected clients for one agent run, limited to enabled servers that serve these workspaces and to each server's
 * allowlist. A server that does not answer is skipped, so one broken server never blocks ingest or Ask.
 */
export async function openMcpSources(workspaceIds: readonly string[]): Promise<MCPToolSource[]> {
  const enabled = (await db().select().from(mcpServers).where(eq(mcpServers.enabled, true))).filter(
    (r) => r.allowedTools.length > 0 && (r.workspaceIds === null || workspaceIds.some((w) => r.workspaceIds!.includes(w))),
  );
  // An OAuth server with no tokens waits for the owner to sign in; connecting would only fail and log noise.
  const signedIn = await Promise.all(enabled.map(async (r) => r.authKind === "headers" || Boolean((await readOAuthState(r)).tokens)));
  const rows = enabled.filter((_, i) => signedIn[i]);
  const opened = await Promise.all(
    rows.map(async (row) => {
      try {
        return await connect(row.url, await credentials(row), row.allowedTools, serverPrefix(row.name));
      } catch (error) {
        console.error("MCP server unavailable", row.name, error);
        await db().update(mcpServers).set({ lastError: message(error), lastCheckedAt: Date.now() }).where(eq(mcpServers.id, row.id));
        return null;
      }
    }),
  );
  return opened.filter((c) => c !== null);
}
