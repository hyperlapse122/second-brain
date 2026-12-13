import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.ts";
import { accessTokens } from "../db/schema.ts";
import { randomToken, sha256Hex } from "../lib/crypto.ts";
import { newId } from "../lib/ids.ts";
import { accessFromGrant, assertOwnerSession, resolveWorkspace, type Access, type Channel } from "./access.ts";
import { invalid, notFound } from "./errors.ts";
import { validateWorkspaceGrant } from "./grant.ts";

export const TOKEN_PREFIX = "sb_";
const LAST_USED_GRANULARITY_MS = 5 * 60_000;

export interface TokenSummary {
  id: string;
  name: string;
  workspaceIds: string[] | null;
  defaultWorkspaceId: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface CreateTokenInput {
  name: string;
  workspaces: string[] | null;
  defaultWorkspace?: string | null;
}

const assertOwner = (access: Access) => assertOwnerSession(access, "manage access tokens");

function summarize(row: typeof accessTokens.$inferSelect): TokenSummary {
  return {
    id: row.id,
    name: row.name,
    workspaceIds: row.workspaceIds,
    defaultWorkspaceId: row.defaultWorkspaceId,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
  };
}

export async function createToken(access: Access, input: CreateTokenInput): Promise<{ token: TokenSummary; plaintext: string }> {
  assertOwner(access);
  const name = input.name.trim().slice(0, 80);
  if (!name) throw invalid("Name is required");
  const idOf = async (ref: string) => (await resolveWorkspace(access, ref, "read")).id;
  const scope = input.workspaces === null ? null : await Promise.all(input.workspaces.map(idOf));
  const defaultWorkspaceId = input.defaultWorkspace ? await idOf(input.defaultWorkspace) : (scope?.[0] ?? access.defaultWorkspaceId);
  const grant = await validateWorkspaceGrant({ workspaceIds: scope, defaultWorkspaceId });

  const plaintext = `${TOKEN_PREFIX}${randomToken(32)}`;
  const row = await db()
    .insert(accessTokens)
    .values({
      id: newId("tk"),
      name,
      tokenHash: await sha256Hex(plaintext),
      workspaceIds: grant.workspaceIds,
      defaultWorkspaceId: grant.defaultWorkspaceId,
    })
    .returning()
    .get();
  return { token: summarize(row), plaintext };
}

export async function listTokens(access: Access): Promise<TokenSummary[]> {
  assertOwner(access);
  const rows = await db().select().from(accessTokens).orderBy(accessTokens.createdAt);
  return rows.map(summarize);
}

export async function revokeToken(access: Access, id: string): Promise<void> {
  assertOwner(access);
  const row = await db()
    .update(accessTokens)
    .set({ revokedAt: Date.now() })
    .where(and(eq(accessTokens.id, id), isNull(accessTokens.revokedAt)))
    .returning({ id: accessTokens.id })
    .get();
  if (!row && !(await db().select({ id: accessTokens.id }).from(accessTokens).where(eq(accessTokens.id, id)).get())) {
    throw notFound("Token");
  }
}

export async function resolveToken(plaintext: string, channel: Channel = "api"): Promise<Access | null> {
  if (!plaintext.startsWith(TOKEN_PREFIX)) return null;
  const row = await db()
    .select()
    .from(accessTokens)
    .where(eq(accessTokens.tokenHash, await sha256Hex(plaintext)))
    .get();
  if (!row || row.revokedAt) return null;
  const now = Date.now();
  if (!row.lastUsedAt || now - row.lastUsedAt > LAST_USED_GRANULARITY_MS) {
    await db().update(accessTokens).set({ lastUsedAt: now }).where(eq(accessTokens.id, row.id));
  }
  return accessFromGrant(row, { actor: `token:${row.name}`, channel, client: row.name, canWrite: true });
}
