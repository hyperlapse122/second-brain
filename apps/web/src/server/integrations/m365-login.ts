import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations, type Integration } from "../db/schema.ts";
import { decryptString, randomToken } from "../lib/crypto.ts";
import { buildAuthorizeUrl, codeRedemption, M365_SCOPES, m365ConfigSchema, requestToken } from "./m365-auth.ts";
import { parseOAuthSecret, pkceChallenge, serializeOAuthSecret } from "./oauth.ts";
import { GRAPH } from "./m365-graph.ts";
import { patchIntegrationSecret } from "./secret.ts";

/**
 * Starts the owner's Microsoft sign-in: PKCE S256, with the verifier kept encrypted in `secret_enc` next to any tokens
 * already there, and the random `state` in `oauth_state` for the callback to find the row.
 */
export async function startM365Login(row: Integration, redirectUri: string): Promise<{ authorizationUrl: string }> {
  const config = m365ConfigSchema.parse(row.config);
  const verifier = randomToken(32);
  const state = randomToken();
  // One UPDATE writes the verifier and the state, so the callback never finds a state without its verifier.
  await patchIntegrationSecret(row.id, (current) => serializeOAuthSecret({ ...parseOAuthSecret(current), pending: { verifier, redirectUri } }), { oauthState: state });
  return {
    authorizationUrl: buildAuthorizeUrl({ tenantId: config.tenantId, clientId: config.clientId, redirectUri, state, challenge: await pkceChallenge(verifier), scope: M365_SCOPES.login, ...(config.upn ? { loginHint: config.upn } : {}) }),
  };
}

/**
 * Trades the code for tokens (no client secret; the PKCE verifier proves the request), reads the account's UPN from
 * `/me`, and activates the row.
 */
export async function finishM365Login(row: Integration, code: string): Promise<void> {
  const config = m365ConfigSchema.parse(row.config);
  const pending = parseOAuthSecret(row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "").pending;
  if (!pending) throw new Error("No sign-in is in progress for this integration");
  const issued = await requestToken(config, codeRedemption({ code, redirectUri: pending.redirectUri, verifier: pending.verifier, scope: M365_SCOPES.redeem }));
  if (!issued.refresh_token) throw new Error("Microsoft returned no refresh token; the offline_access consent is missing");
  const me = await fetch(`${GRAPH}/me?$select=userPrincipalName,mail`, { headers: { authorization: `Bearer ${issued.access_token}` }, signal: AbortSignal.timeout(20_000) });
  if (!me.ok) throw new Error(`Reading the signed-in account failed (${me.status})`);
  const profile = (await me.json()) as { userPrincipalName?: string; mail?: string };
  const upn = profile.userPrincipalName ?? profile.mail;
  if (!upn) throw new Error("Microsoft did not name the signed-in account");
  const tokens = { refreshToken: issued.refresh_token, accessToken: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1000, scope: issued.scope ?? M365_SCOPES.redeem };
  await patchIntegrationSecret(row.id, () => serializeOAuthSecret({ tokens }));
  await db()
    .update(integrations)
    .set({
      // A paused row stays paused: signing in again is not the owner asking to resume.
      status: row.status === "paused" ? "paused" : "active",
      lastError: null,
      config: sql`json_set(${integrations.config}, '$.upn', ${upn}, '$.label', ${upn})`,
      // Another account has another inbox and other chats, so the old positions mean nothing.
      ...(config.upn && config.upn !== upn ? { cursor: {} } : {}),
    })
    .where(eq(integrations.id, row.id));
}
