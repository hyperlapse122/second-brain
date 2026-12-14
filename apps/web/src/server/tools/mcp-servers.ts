import { env } from "cloudflare:workers";
import type { MCPToolSource } from "@tanstack/ai";
import { asc, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { mcpServers, type McpServer } from "../db/schema.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import { newId } from "../lib/ids.ts";

const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;

export interface McpToolInfo {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
}

export type McpServerView = Omit<McpServer, "headersEnc"> & { headerNames: string[] };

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
  const { headersEnc: _secret, ...rest } = row;
  return { ...rest, headerNames: Object.keys(await readHeaders(row)) };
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

async function connect(url: string, headers: Record<string, string>, allowed?: readonly string[], prefix?: string) {
  const [{ createMCPClient }, { CfWorkerJsonSchemaValidator }] = await Promise.all([
    import("@tanstack/ai-mcp"),
    import("@modelcontextprotocol/client/validators/cf-worker"),
  ]);
  return createMCPClient({
    transport: { type: "http", url, headers },
    name: "second-brain",
    ...(prefix ? { prefix } : {}),
    // A predicate, not a name list: a list throws when the server drops a tool, which would take every tool down.
    ...(allowed ? { toolFilter: (tool: { name: string }) => allowed.includes(tool.name) } : {}),
    clientOptions: { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    requestOptions: { timeout: CALL_TIMEOUT_MS },
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  });
}

async function discoverTools(url: string, headers: Record<string, string>): Promise<McpToolInfo[]> {
  const client = await connect(url, headers);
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

export interface NewMcpServer {
  name: string;
  url: string;
  headers: Record<string, string>;
}

/** Connects once to prove the URL and credentials work, then stores the server with only its read-only tools allowed. */
export async function createMcpServer(access: Access, input: NewMcpServer): Promise<{ server: McpServerView; tools: McpToolInfo[] }> {
  assertManage(access);
  const url = parseServerUrl(input.url);
  const headers = parseHeaders(input.headers);
  const tools = await discoverTools(url, headers).catch((error: unknown) => {
    throw invalid(`Could not connect to the MCP server: ${error instanceof Error ? error.message : String(error)}`);
  });
  const name = input.name.trim() || new URL(url).hostname;
  // Tool names carry the prefix, and two servers with one prefix would collide and fail every run that loads both.
  const taken = (await db().select({ name: mcpServers.name }).from(mcpServers)).find((r) => serverPrefix(r.name) === serverPrefix(name));
  if (taken) throw invalid(`"${name}" clashes with the MCP server "${taken.name}"; choose a more distinct name`);
  const row = await db()
    .insert(mcpServers)
    .values({
      id: newId("mcp"),
      name,
      url,
      headersEnc: Object.keys(headers).length ? await encryptString(env.ENCRYPTION_KEY, JSON.stringify(headers)) : null,
      allowedTools: tools.filter((t) => t.readOnly).map((t) => t.name),
      lastCheckedAt: Date.now(),
    })
    .returning()
    .get();
  return { server: await view(row), tools };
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
    const tools = await discoverTools(row.url, await readHeaders(row));
    const updated = await db().update(mcpServers).set({ lastError: null, lastCheckedAt: Date.now() }).where(eq(mcpServers.id, id)).returning().get();
    return { server: await view(updated), tools };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    const updated = await db().update(mcpServers).set({ lastError: message, lastCheckedAt: Date.now() }).where(eq(mcpServers.id, id)).returning().get();
    return { server: await view(updated), tools: [], error: message };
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
  const rows = (await db().select().from(mcpServers).where(eq(mcpServers.enabled, true))).filter(
    (r) => r.allowedTools.length > 0 && (r.workspaceIds === null || workspaceIds.some((w) => r.workspaceIds!.includes(w))),
  );
  const opened = await Promise.all(
    rows.map(async (row) => {
      try {
        return await connect(row.url, await readHeaders(row), row.allowedTools, serverPrefix(row.name));
      } catch (error) {
        console.error("MCP server unavailable", row.name, error);
        await db()
          .update(mcpServers)
          .set({ lastError: (error instanceof Error ? error.message : String(error)).slice(0, 300), lastCheckedAt: Date.now() })
          .where(eq(mcpServers.id, row.id));
        return null;
      }
    }),
  );
  return opened.filter((c) => c !== null);
}
