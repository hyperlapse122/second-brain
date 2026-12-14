import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations } from "../db/schema.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";

/** Rewrites an integration's decrypted secret. It sees the latest stored value and returns the new one. */
export type PatchSecret = (change: (current: string) => string | Promise<string>) => Promise<string>;

/**
 * Applies `change` to the stored secret with a compare-and-swap on the ciphertext, and retries when another run
 * wrote first. A cron sync and a dashboard sync that refresh one login together therefore never erase each other:
 * each `change` sees what the other saved. An empty secret (an OAuth login not done yet) reads as "".
 */
export async function patchIntegrationSecret(
  id: string,
  change: (current: string) => string | Promise<string>,
  /** Other columns written in the same UPDATE as the secret. */
  also: { oauthState?: string | null } = {},
): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db().select({ secretEnc: integrations.secretEnc }).from(integrations).where(eq(integrations.id, id)).get();
    if (!row) throw new Error("This integration was deleted");
    const current = row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "";
    const next = await change(current);
    if (next === current && !Object.keys(also).length) return current;
    const secretEnc = await encryptString(env.ENCRYPTION_KEY, next);
    const written = await db()
      .update(integrations)
      .set({ secretEnc, ...also })
      .where(and(eq(integrations.id, id), eq(integrations.secretEnc, row.secretEnc)))
      .returning({ id: integrations.id })
      .get();
    if (written) return next;
  }
  throw new Error("Another run kept changing this integration's login; try again");
}
