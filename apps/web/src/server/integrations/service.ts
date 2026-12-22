import { env } from "cloudflare:workers";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { accountConnections, integrationItems, integrations, type Integration } from "../db/schema.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { resolveContainer } from "../domain/notes.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import { newId } from "../lib/ids.ts";
import { notSignedIn, SigninRequiredError } from "./oauth.ts";
import { D1_QUERY_LIMIT, queriesSpent } from "../db/query-budget.ts";
import { QUERIES } from "./query-cost.ts";
import { dueIntegrations } from "./due.ts";
import { Mirror } from "./mirror.ts";
import { loadProvider, type ProviderName } from "./registry.ts";
import { patchIntegrationSecret, rotateAccountSecret } from "./secret.ts";
import { settingsWrites, splitConfig, type SettingsPatches, type SettingsViews } from "./settings-table.ts";
import type { MailSource, SourceContext } from "./types.ts";
import { ACCOUNT_PROVIDER_NAMES, needsSignin, usesAccountLogin, type AccountProvider } from "../../shared/enums.ts";

export type IntegrationView = Omit<Integration, "secretEnc" | "cursor" | "config" | "oauthState"> & {
  config: Record<string, string | number | boolean | null>;
} & SettingsViews;

const accountStates = () => db().select({ provider: accountConnections.provider, account: accountConnections.account, status: accountConnections.status }).from(accountConnections);
type AccountStates = Awaited<ReturnType<typeof accountStates>>;

/** A row that reads through an account sign-in shows that connection's account, and waits for sign-in while it is not active. */
const view = ({ secretEnc: _secret, cursor: _cursor, oauthState: _state, config, ...rest }: Integration, accounts: AccountStates): IntegrationView => {
  const { plain, views } = splitConfig(rest.provider, config);
  const shown = { ...rest, config: plain as IntegrationView["config"], ...views };
  if (!usesAccountLogin(rest.provider)) return shown;
  const connection = accounts.find((a) => a.provider === rest.provider);
  return {
    ...shown,
    status: rest.status !== "paused" && connection?.status !== "active" ? "signin" : rest.status,
    config: { ...shown.config, label: connection?.account ?? "" },
  };
};

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

export async function listIntegrations(access: Access): Promise<IntegrationView[]> {
  assertManage(access);
  const rows = await db().select().from(integrations).orderBy(asc(integrations.createdAt));
  const accounts = await accountStates();
  return rows.map((row) => view(row, accounts));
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
      // An account sign-in is not the row's own, so the row has nothing to wait for by itself.
      status: needsSignin(input.provider) && !usesAccountLogin(input.provider) ? "signin" : "active",
      config: { ...config, label },
    })
    .returning()
    .get();
  return view(row, await accountStates());
}

const setConfigPathsInPlace = (config: Record<string, unknown>, paths: ReadonlyArray<readonly [string, unknown]>) => {
  const next = { ...config };
  for (const [path, value] of paths) {
    const key = path.startsWith("$.") ? path.slice(2) : path;
    next[key] = value;
  }
  return next;
};

export type IntegrationPatch = { name?: string } & SettingsPatches;

export async function updateIntegration(access: Access, id: string, patch: IntegrationPatch): Promise<IntegrationView> {
  assertManage(access);
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const name = patch.name?.trim();
  if (patch.name !== undefined && !name) throw invalid("The name cannot be empty");
  const writes = settingsWrites(row.provider, row.config, patch, invalid);
  const config = setConfigPathsInPlace(row.config, writes);
  const updated = await db()
    .update(integrations)
    .set({
      ...(name ? { name } : {}),
      ...(writes.length > 0 ? { config } : {}),
    })
    .where(eq(integrations.id, id))
    .returning()
    .get();
  return view(updated, await accountStates());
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

type Reach = SourceContext & {
  /** Set for an account sign-in: marks it signed out, unless a sign-in finished since this run last read the login. */
  signinLost?: (lastError: string) => Promise<unknown>;
};

async function accountReach(row: Integration, provider: AccountProvider): Promise<Reach> {
  const connection = await db().select().from(accountConnections).where(eq(accountConnections.provider, provider)).get();
  if (connection?.status !== "active" || !connection.account) throw notSignedIn(ACCOUNT_PROVIDER_NAMES[provider]);
  let held = connection.secretEnc;
  return {
    integration: row,
    secret: await decryptString(env.ENCRYPTION_KEY, held),
    account: connection.account,
    config: row.config,
    async patchSecret(change) {
      const patched = await rotateAccountSecret(provider, change);
      held = patched.secretEnc;
      return patched.secret;
    },
    signinLost: (lastError) =>
      db()
        .update(accountConnections)
        .set({ status: "signin", lastError })
        .where(and(eq(accountConnections.provider, provider), eq(accountConnections.secretEnc, held))),
  };
}

/** What a provider needs to reach its source for this row: the decrypted secret, and a way to save a rotated one. */
async function sourceContext(row: Integration): Promise<Reach> {
  if (usesAccountLogin(row.provider)) return accountReach(row, row.provider);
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
  let reach: Reach | undefined;
  try {
    const provider = await loadProvider(row.provider);
    reach = await sourceContext(row);
    const { signinLost: _, ...context } = reach;
    const outcome = await provider.sync({
      ...context,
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
    // An account sign-in is lost on its connection, which stops every row that reads through it; the row only failed.
    const signedOut = error instanceof SigninRequiredError;
    if (signedOut) await reach?.signinLost?.(message);
    const failed = signedOut && !usesAccountLogin(row.provider) ? "signin" : "error";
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

