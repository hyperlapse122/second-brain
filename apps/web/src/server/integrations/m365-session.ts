import { env } from "cloudflare:workers";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations } from "../db/schema.ts";
import { decryptString } from "../lib/crypto.ts";
import { M365Tokens, m365ConfigSchema } from "./m365-auth.ts";
import { parseOAuthSecret } from "./oauth.ts";
import { patchIntegrationSecret } from "./secret.ts";

/** Tokens for the first live Microsoft 365 sign-in in a workspace, with the account's address. Null when there is none. */
export async function openM365Session(workspaceId: string): Promise<{ tokens: M365Tokens; upn: string; clientId: string } | null> {
  const rows = await db()
    .select()
    .from(integrations)
    .where(and(eq(integrations.workspaceId, workspaceId), eq(integrations.provider, "m365"), inArray(integrations.status, ["active", "error"])))
    .orderBy(asc(integrations.createdAt));
  for (const row of rows) {
    const config = m365ConfigSchema.parse(row.config);
    const secret = parseOAuthSecret(row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "");
    if (!secret.tokens || !config.upn) continue;
    return { tokens: new M365Tokens({ config, secret, patch: async (change) => (await patchIntegrationSecret(row.id, change)).secret, now: () => Date.now() }), upn: config.upn, clientId: config.clientId };
  }
  return null;
}
