import { env } from "cloudflare:workers";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrationItems, integrations, type Integration } from "../db/schema.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { resolveContainer } from "../domain/notes.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import { newId } from "../lib/ids.ts";
import { applyMailPolicyPatch, readMailPolicy, type MailPolicy, type MailPolicyPatch } from "./mail/policy.ts";
import { SigninRequiredError } from "./oauth.ts";
import { googleConfigSchema } from "./google-config.ts";
import type { DrivePatch, DriveSource } from "../../shared/drive.ts";
import { D1_QUERY_LIMIT, queriesSpent } from "../db/query-budget.ts";
import { QUERIES } from "./query-cost.ts";
import { dueIntegrations } from "./due.ts";
import { Mirror } from "./mirror.ts";
import { loadProvider, type ProviderName } from "./registry.ts";
import { patchIntegrationSecret } from "./secret.ts";
import { applyChatPolicyPatch, readChatPolicy, type ChatPolicy, type ChatPolicyPatch } from "./teams-triage.ts";
import type { MailSource, SourceContext } from "./types.ts";
import { hasChatPolicy, hasDriveSources, isMailSource, needsSignin } from "../../shared/enums.ts";

export type IntegrationView = Omit<Integration, "secretEnc" | "cursor" | "config" | "oauthState"> & {
  config: Record<string, string | number | boolean | null>;
  /** The triage and attachment policy of a mail integration (IMAP, Microsoft 365); null for other sources. */
  mail: MailPolicy | null;
  /** The Teams chat policy of a Microsoft 365 integration; null for other sources. */
  chat: ChatPolicy | null;
  /** Which Drive files a Google integration mirrors; null for other sources. */
  drive: { sources: DriveSource[] } | null;
};

/** What a Google row shows when its stored config cannot be read: the selection a new row starts with. */
const DEFAULT_DRIVE_SOURCES: DriveSource[] = [{ kind: "shared" }];

const view = ({ secretEnc: _secret, cursor: _cursor, oauthState: _state, config, ...rest }: Integration): IntegrationView => {
  const { mail: _mail, chat: _chat, sources: _sources, ...plain } = config;
  return {
    ...rest,
    config: plain as IntegrationView["config"],
    mail: isMailSource(rest.provider) ? readMailPolicy(config) : null,
    chat: hasChatPolicy(rest.provider) ? readChatPolicy(config) : null,
    drive: hasDriveSources(rest.provider) ? { sources: googleConfigSchema.safeParse(config).data?.sources ?? DEFAULT_DRIVE_SOURCES } : null,
  };
};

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
  if (!needsSignin(input.provider) && !input.secret) throw invalid("A credential is required");
  const { label } = await provider.validate(input.secret, config);
  const row = await db()
    .insert(integrations)
    .values({
      id: newId("int"),
      provider: input.provider,
      name: input.name.trim() || label,
      workspaceId: workspace.id,
      containerId: container?.id ?? null,
      // A source that signs in through OAuth has no secret until the owner logs in; "" is how the row says so.
      secretEnc: needsSignin(input.provider) ? "" : await encryptString(env.ENCRYPTION_KEY, input.secret),
      status: needsSignin(input.provider) ? "signin" : "active",
      config: { ...config, label },
    })
    .returning()
    .get();
  return view(row);
}

const setConfigPathsInPlace = (paths: ReadonlyArray<readonly [string, unknown]>) =>
  paths.reduce((acc, [path, value]) => sql`json_set(${acc}, ${path}, json(${JSON.stringify(value)}))`, sql`${integrations.config}`);

export interface IntegrationPatch {
  name?: string;
  mail?: MailPolicyPatch;
  chat?: ChatPolicyPatch;
  /** New Drive selectors. The sync starts over, so files outside them are removed and new ones imported. */
  drive?: DrivePatch;
}

export async function updateIntegration(access: Access, id: string, patch: IntegrationPatch): Promise<IntegrationView> {
  assertManage(access);
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const name = patch.name?.trim();
  if (patch.name !== undefined && !name) throw invalid("The name cannot be empty");
  if (patch.mail && !isMailSource(row.provider)) throw invalid(`${row.provider} has no mail policy`);
  if (patch.chat && !hasChatPolicy(row.provider)) throw invalid(`${row.provider} has no chat policy`);
  if (patch.drive && !hasDriveSources(row.provider)) throw invalid(`${row.provider} has no Drive sources`);
  const mail = patch.mail ? applyMailPolicyPatch(readMailPolicy(row.config), patch.mail) : null;
  const chat = patch.chat ? applyChatPolicyPatch(readChatPolicy(row.config), patch.chat) : null;
  const policies = [mail ? (["$.mail", mail] as const) : null, chat ? (["$.chat", chat] as const) : null, patch.drive ? (["$.sources", patch.drive.sources] as const) : null].filter((p) => p !== null);
  const config = setConfigPathsInPlace(policies);
  const updated = await db()
    .update(integrations)
    .set({
      ...(name ? { name } : {}),
      ...(policies.length > 0 ? { config } : {}),
    })
    .where(eq(integrations.id, id))
    .returning()
    .get();
  return view(updated);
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

/** What a provider needs to reach its source for this row: the decrypted secret, and a way to save a rotated one. */
async function sourceContext(row: Integration): Promise<SourceContext> {
  return {
    integration: row,
    secret: row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "",
    config: row.config,
    patchSecret: (change) => patchIntegrationSecret(row.id, change),
  };
}

/** Opens the mailbox behind a mail integration; null for a source that is not a mailbox. */
export async function openMailSource(row: Integration): Promise<MailSource | null> {
  const provider = await loadProvider(row.provider);
  return provider.openMailSource ? provider.openMailSource(await sourceContext(row)) : null;
}

async function runSync(id: string): Promise<SyncSummary & { error?: string }> {
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const now = Date.now();
  // Stamped before any work, so a run that dies here still sends this integration to the back of the due list.
  await db().update(integrations).set({ lastAttemptAt: now }).where(eq(integrations.id, id));
  try {
    const provider = await loadProvider(row.provider);
    const outcome = await provider.sync({
      ...(await sourceContext(row)),
      cursor: row.cursor,
      mirror: new Mirror(row),
      now,
      saveCursor: async (cursor) => {
        await db().update(integrations).set({ cursor }).where(eq(integrations.id, id));
      },
    });
    await db()
      .update(integrations)
      .set({ cursor: outcome.cursor, status: row.status === "paused" ? "paused" : "active", lastSyncedAt: now, lastError: null })
      .where(eq(integrations.id, id));
    return { created: outcome.created, updated: outcome.updated, removed: outcome.removed };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    console.error("integration sync failed", row.provider, id, message);
    // A login that cannot be refreshed needs the owner, not another retry, so scheduled syncs stop until it is redone.
    const failed = error instanceof SigninRequiredError ? "signin" : "error";
    await db()
      .update(integrations)
      .set({ status: row.status === "paused" ? "paused" : failed, lastError: message })
      .where(eq(integrations.id, id));
    return { created: 0, updated: 0, removed: 0, error: message };
  }
}

/** D1 queries kept out of the invocation's budget, for whatever the declared counts miss. */
const SAFETY_MARGIN = 30;

/**
 * Runs the due integrations one after another in this invocation. A separate invocation each (a Queue, a self-call,
 * `waitUntil`) would not reliably contain a crash: invocations of one Worker can share an isolate, and running out of
 * memory ends every request in it. The due list's order does contain it: the integration whose run died goes last.
 */
export async function syncDueIntegrations(limit = 5): Promise<number> {
  const rows = await dueIntegrations(db(), limit);
  // What the rows admitted so far may still spend, which the count of executed queries misses: a finished row's
  // enrichment is still in flight, and a running row has not spent its worst case yet.
  let committed = queriesSpent();
  let ran = 0;
  for (const { id, provider: name } of rows) {
    let cost: number = QUERIES.run;
    try {
      cost += (await loadProvider(name)).maxQueries;
    } catch {
      // An unknown provider is a failed run, which `runSync` records on the row (and stamps it) like any other.
    }
    // D1 fails every query past its per-invocation limit, the write of a row's error status included. A row whose
    // worst case does not fit is skipped, and a cheaper one after it may still run. A skipped row is not stamped, so
    // it stays first in the due list for the next invocation.
    const left = D1_QUERY_LIMIT - SAFETY_MARGIN - Math.max(queriesSpent(), committed);
    if (left < cost) {
      console.warn("integration skipped: not enough D1 queries left in this invocation", id, name, { left, needed: cost });
      continue;
    }
    committed = Math.max(queriesSpent(), committed) + cost;
    await runSync(id);
    ran++;
  }
  return ran;
}

