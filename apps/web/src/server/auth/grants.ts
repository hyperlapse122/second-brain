import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.ts";
import { mcpGrants, oauthAccessToken, oauthConsent, oauthRefreshToken } from "../db/schema.ts";
import { accessFromGrant, assertOwnerSession, type Access, type Channel } from "../domain/access.ts";
import { validateWorkspaceGrant } from "../domain/grant.ts";
import type { McpCaller } from "../mcp/server.ts";
import { SCOPE_WRITE } from "./constants.ts";

export interface GrantChoice {
  userId: string;
  clientId: string;
  clientName: string;
  workspaceIds: string[] | null;
  defaultWorkspaceId: string;
  canWrite: boolean;
}

export const clientLabel = (name: string | null | undefined) =>
  (name ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

export async function saveGrant(choice: GrantChoice): Promise<void> {
  const grant = await validateWorkspaceGrant(choice);
  const values = {
    userId: choice.userId,
    clientId: choice.clientId,
    clientName: clientLabel(choice.clientName) || "mcp",
    ...grant,
    canWrite: choice.canWrite,
  };
  await db()
    .insert(mcpGrants)
    .values(values)
    .onConflictDoUpdate({
      target: [mcpGrants.userId, mcpGrants.clientId],
      set: { clientName: values.clientName, workspaceIds: values.workspaceIds, defaultWorkspaceId: values.defaultWorkspaceId, canWrite: values.canWrite, updatedAt: Date.now() },
    });
}

export async function callerFromToken(claims: { sub?: string; azp?: unknown; scope?: unknown }, channel: Channel = "mcp"): Promise<McpCaller | null> {
  const clientId = typeof claims.azp === "string" ? claims.azp : null;
  if (!claims.sub || !clientId) return null;
  const grant = await db()
    .select()
    .from(mcpGrants)
    .where(and(eq(mcpGrants.userId, claims.sub), eq(mcpGrants.clientId, clientId)))
    .get();
  if (!grant) return null;
  const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
  const canWrite = grant.canWrite && scopes.includes(SCOPE_WRITE);
  return {
    access: accessFromGrant(grant, { actor: `${channel}:${grant.clientName}`, channel, client: grant.clientName, canWrite }),
  };
}

export async function forgetConsent(userId: string, clientId: string): Promise<void> {
  await db().delete(oauthConsent).where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)));
}

export interface Connection {
  clientId: string;
  clientName: string;
  workspaceIds: string[] | null;
  defaultWorkspaceId: string;
  canWrite: boolean;
  createdAt: number;
}

export async function listConnections(access: Access): Promise<Connection[]> {
  assertOwnerSession(access, "manage connections");
  return db()
    .select({
      clientId: mcpGrants.clientId,
      clientName: mcpGrants.clientName,
      workspaceIds: mcpGrants.workspaceIds,
      defaultWorkspaceId: mcpGrants.defaultWorkspaceId,
      canWrite: mcpGrants.canWrite,
      createdAt: mcpGrants.createdAt,
    })
    .from(mcpGrants)
    .orderBy(asc(mcpGrants.createdAt));
}

export async function revokeConnection(access: Access, clientId: string): Promise<void> {
  assertOwnerSession(access, "manage connections");
  const now = new Date();
  await db().batch([
    db().delete(mcpGrants).where(eq(mcpGrants.clientId, clientId)),
    db().delete(oauthConsent).where(eq(oauthConsent.clientId, clientId)),
    db().update(oauthAccessToken).set({ revoked: now }).where(and(eq(oauthAccessToken.clientId, clientId), isNull(oauthAccessToken.revoked))),
    db().update(oauthRefreshToken).set({ revoked: now }).where(and(eq(oauthRefreshToken.clientId, clientId), isNull(oauthRefreshToken.revoked))),
  ]);
}
