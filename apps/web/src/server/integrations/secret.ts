import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { accountConnections, integrations } from "../db/schema.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import type { AccountProvider } from "../../shared/enums.ts";

/** Rewrites a stored login's decrypted secret. It sees the latest stored value and returns the new one. */
export type PatchSecret = (change: (current: string) => string | Promise<string>) => Promise<string>;

/** The secret as it is after a patch, and the stored ciphertext that holds it. */
export interface PatchedSecret {
  secret: string;
  secretEnc: string;
}

/** Other columns written in the same UPDATE as the secret. */
interface Also {
  oauthState?: string | null;
}

/** Where one login's ciphertext is stored. `replace` writes only over `expected`, and says whether it did. */
interface SecretCell {
  read(): Promise<string>;
  replace(expected: string, next: string): Promise<boolean>;
}

/**
 * Applies `change` to the stored secret with a compare-and-swap on the ciphertext, and retries when another run
 * wrote first. A cron sync and a dashboard sync that refresh one login together therefore never erase each other:
 * each `change` sees what the other saved. An empty secret (an OAuth login not done yet) reads as "".
 */
async function swapSecret(cell: SecretCell, change: (current: string) => string | Promise<string>, force: boolean): Promise<PatchedSecret> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const stored = await cell.read();
    const current = stored ? await decryptString(env.ENCRYPTION_KEY, stored) : "";
    const next = await change(current);
    if (next === current && !force) return { secret: current, secretEnc: stored };
    const secretEnc = await encryptString(env.ENCRYPTION_KEY, next);
    if (await cell.replace(stored, secretEnc)) return { secret: next, secretEnc };
  }
  throw new Error("Another run kept changing this login; try again");
}

export async function patchIntegrationSecret(id: string, change: (current: string) => string | Promise<string>, also: Also = {}): Promise<string> {
  const cell: SecretCell = {
    async read() {
      const row = await db().select({ secretEnc: integrations.secretEnc }).from(integrations).where(eq(integrations.id, id)).get();
      if (!row) throw new Error("This integration was deleted");
      return row.secretEnc;
    },
    async replace(expected, secretEnc) {
      const match = and(eq(integrations.id, id), eq(integrations.secretEnc, expected));
      return Boolean(await db().update(integrations).set({ secretEnc, ...also }).where(match).returning({ id: integrations.id }).get());
    },
  };
  return (await swapSecret(cell, change, Object.keys(also).length > 0)).secret;
}

const accountCell = (provider: AccountProvider, also: Partial<typeof accountConnections.$inferInsert>): SecretCell => ({
  async read() {
    const row = await db().select({ secretEnc: accountConnections.secretEnc }).from(accountConnections).where(eq(accountConnections.provider, provider)).get();
    if (!row) throw new Error("This account was disconnected");
    return row.secretEnc;
  },
  async replace(expected, secretEnc) {
    const match = and(eq(accountConnections.provider, provider), eq(accountConnections.secretEnc, expected));
    return Boolean(await db().update(accountConnections).set({ secretEnc, ...also }).where(match).returning({ provider: accountConnections.provider }).get());
  },
});

/** Writes the start of a sign-in, with the `oauthState` that finds it again. */
export const patchAccountSecret = (provider: AccountProvider, change: (current: string) => string | Promise<string>, also: Required<Also>) => swapSecret(accountCell(provider, also), change, true);

/**
 * Saves tokens a refresh returned. They prove the sign-in works, so the write also takes back a `signin` that a
 * concurrent run set when GitHub refused it the same refresh token and these tokens came later than it waited.
 */
export const rotateAccountSecret = (provider: AccountProvider, change: (current: string) => string | Promise<string>) => swapSecret(accountCell(provider, { status: "active", lastError: null }), change, false);
