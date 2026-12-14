import { env, exports } from "cloudflare:workers";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.ts";
import { integrations } from "../../db/schema.ts";
import { decryptString } from "../../lib/crypto.ts";
import { M365Tokens, m365ConfigSchema, MIP_SCOPES, parseM365Secret } from "../m365-auth.ts";
import { patchIntegrationSecret } from "../secret.ts";
import { createMipClient, type MipAuth, type MipService } from "./mip.ts";

const RMS = "https://aadrm.com";

/** The container's Durable Object, or null where it is not deployed (local runs, a Worker without the container). */
function decryptorStub(): { fetch(request: Request): Promise<Response> } | null {
  try {
    return exports.MipDecryptor?.getByName("mip") ?? null;
  } catch {
    return null;
  }
}

/**
 * The MIP decryptor for one workspace, signed in as that workspace's Microsoft 365 account: tokens come from the
 * first live m365 integration there. Null when there is no such sign-in or no container, so the pipeline notes the
 * file as protected and moves on. Never throws.
 */
export async function openMip(workspaceId: string): Promise<MipService | null> {
  const stub = decryptorStub();
  if (!stub) return null;
  try {
    const rows = await db()
      .select()
      .from(integrations)
      .where(and(eq(integrations.workspaceId, workspaceId), eq(integrations.provider, "m365"), inArray(integrations.status, ["active", "error"])))
      .orderBy(asc(integrations.createdAt));
    for (const row of rows) {
      const config = m365ConfigSchema.parse(row.config);
      const secret = parseM365Secret(row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "");
      if (!secret.tokens || !config.upn) continue;
      const tokens = new M365Tokens({ config, secret, patch: (change) => patchIntegrationSecret(row.id, change), now: () => Date.now() });
      // The ProtectionOnly engine reads only the RMS token; the policy-service token (MIP_SCOPES) would be ignored.
      const auth: MipAuth = { identity: config.upn, clientId: config.clientId, tokens: { [RMS]: await tokens.resource(MIP_SCOPES[RMS]) } };
      return createMipClient(
        (path, body) => stub.fetch(new Request(`http://mip${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })),
        auth,
      );
    }
  } catch (error) {
    console.error("MIP is unavailable for this workspace", error instanceof Error ? error.message : error);
  }
  return null;
}
