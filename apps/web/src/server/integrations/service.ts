import { env } from "cloudflare:workers";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrationItems, integrations, type Integration } from "../db/schema.ts";
import { notFound } from "../domain/errors.ts";
import { resolveContainer } from "../domain/notes.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import { newId } from "../lib/ids.ts";
import { Mirror } from "./mirror.ts";
import { loadProvider, type ProviderName } from "./registry.ts";

export type IntegrationView = Omit<Integration, "secretEnc" | "cursor" | "config"> & {
  config: Record<string, string | number | boolean | null>;
};

const view = ({ secretEnc: _secret, cursor: _cursor, config, ...rest }: Integration): IntegrationView => ({
  ...rest,
  config: config as IntegrationView["config"],
});

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

export async function listIntegrations(access: Access): Promise<IntegrationView[]> {
  assertManage(access);
  const rows = await db().select().from(integrations).orderBy(asc(integrations.createdAt));
  return rows.map(view);
}

export interface NewIntegration {
  provider: ProviderName;
  name: string;
  workspace: string;
  container?: string | null;
  secret: string;
  config: unknown;
}

export async function createIntegration(access: Access, input: NewIntegration): Promise<IntegrationView> {
  assertManage(access);
  const workspace = await resolveWorkspace(access, input.workspace, "write");
  const container = await resolveContainer(workspace.id, input.container);
  const provider = await loadProvider(input.provider);
  const config = provider.parseConfig(input.config);
  const { label } = await provider.validate(input.secret, config);
  const row = await db()
    .insert(integrations)
    .values({
      id: newId("int"),
      provider: input.provider,
      name: input.name.trim() || label,
      workspaceId: workspace.id,
      containerId: container?.id ?? null,
      secretEnc: await encryptString(env.ENCRYPTION_KEY, input.secret),
      config: { ...config, label },
    })
    .returning()
    .get();
  return view(row);
}

export async function setIntegrationPaused(access: Access, id: string, paused: boolean): Promise<void> {
  assertManage(access);
  const row = await db()
    .update(integrations)
    .set({ status: paused ? "paused" : "active", lastError: null })
    .where(eq(integrations.id, id))
    .returning({ id: integrations.id })
    .get();
  if (!row) throw notFound(`Integration ${id}`);
}

export async function deleteIntegration(access: Access, id: string): Promise<void> {
  assertManage(access);
  await db().batch([
    db().delete(integrationItems).where(eq(integrationItems.integrationId, id)),
    db().delete(integrations).where(eq(integrations.id, id)),
  ]);
}

export interface SyncSummary {
  created: number;
  updated: number;
  removed: number;
}

export async function syncIntegration(access: Access, id: string): Promise<SyncSummary & { error?: string }> {
  assertManage(access);
  return runSync(id);
}

async function runSync(id: string): Promise<SyncSummary & { error?: string }> {
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const now = Date.now();
  try {
    const provider = await loadProvider(row.provider);
    const outcome = await provider.sync({
      integration: row,
      secret: await decryptString(env.ENCRYPTION_KEY, row.secretEnc),
      config: row.config,
      cursor: row.cursor,
      mirror: new Mirror(row),
      now,
    });
    await db()
      .update(integrations)
      .set({ cursor: outcome.cursor, status: row.status === "paused" ? "paused" : "active", lastSyncedAt: now, lastError: null })
      .where(eq(integrations.id, id));
    return { created: outcome.created, updated: outcome.updated, removed: outcome.removed };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    console.error("integration sync failed", row.provider, id, message);
    await db()
      .update(integrations)
      .set({ status: row.status === "paused" ? "paused" : "error", lastError: message })
      .where(eq(integrations.id, id));
    return { created: 0, updated: 0, removed: 0, error: message };
  }
}

export async function syncDueIntegrations(limit = 5): Promise<number> {
  const rows = await db()
    .select({ id: integrations.id })
    .from(integrations)
    .where(inArray(integrations.status, ["active", "error"]))
    .orderBy(sql`${integrations.lastSyncedAt} IS NOT NULL`, asc(integrations.lastSyncedAt))
    .limit(limit);
  for (const { id } of rows) await runSync(id);
  return rows.length;
}

