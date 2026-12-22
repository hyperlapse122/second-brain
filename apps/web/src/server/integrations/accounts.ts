import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { accountConnections, integrations } from "../db/schema.ts";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { decryptString } from "../lib/crypto.ts";
import { ACCOUNT_PROVIDER_NAMES, ACCOUNT_PROVIDERS, type AccountProvider, type AccountStatus } from "../../shared/enums.ts";
import { notSignedIn } from "./oauth.ts";
import { type PatchSecret, rotateAccountSecret } from "./secret.ts";

/** One account provider as the account page shows it. `status` is null while there is no connection at all. */
export interface AccountView {
  provider: AccountProvider;
  account: string | null;
  status: AccountStatus | null;
  lastError: string | null;
  /** The workspaces whose connections read through this sign-in. */
  workspaceIds: string[];
}

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

export async function listAccounts(access: Access): Promise<AccountView[]> {
  assertManage(access);
  const connections = await db().select().from(accountConnections);
  const rows = await db().select({ provider: integrations.provider, workspaceId: integrations.workspaceId }).from(integrations);
  return ACCOUNT_PROVIDERS.map((provider) => {
    const connection = connections.find((c) => c.provider === provider);
    return {
      provider,
      account: connection?.account ?? null,
      status: connection?.status ?? null,
      lastError: connection?.lastError ?? null,
      workspaceIds: [...new Set(rows.filter((row) => row.provider === provider).map((row) => row.workspaceId))],
    };
  });
}

/** Forgets the sign-in. The provider's integrations and their notes stay, and wait for the next sign-in. */
export async function disconnectAccount(access: Access, provider: AccountProvider): Promise<void> {
  assertManage(access);
  await db().delete(accountConnections).where(eq(accountConnections.provider, provider));
}

/** One run's use of an account sign-in: its secret, how to save a rotated one, and how to report it lost. */
export interface AccountSession {
  account: string;
  secret: string;
  patchSecret: PatchSecret;
  /** Marks the connection signed out, unless a sign-in finished since this session last read the login. */
  signinLost(lastError: string): Promise<unknown>;
}

export async function openAccountSession(provider: AccountProvider): Promise<AccountSession> {
  const connection = await db().select().from(accountConnections).where(eq(accountConnections.provider, provider)).get();
  if (connection?.status !== "active" || !connection.account) throw notSignedIn(ACCOUNT_PROVIDER_NAMES[provider]);
  let held = connection.secretEnc;
  return {
    account: connection.account,
    secret: await decryptString(env.ENCRYPTION_KEY, held),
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
