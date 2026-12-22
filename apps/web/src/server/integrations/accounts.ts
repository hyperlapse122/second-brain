import { eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { accountConnections, integrations } from "../db/schema.ts";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { ACCOUNT_PROVIDERS, type AccountProvider, type AccountStatus } from "../../shared/enums.ts";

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
