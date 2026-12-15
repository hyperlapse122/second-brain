import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations, type Integration } from "../db/schema.ts";
import { decryptString, randomToken } from "../lib/crypto.ts";
import {
  buildGoogleAuthorizeUrl,
  googleClient,
  googleCodeRedemption,
  grantsDriveRead,
  requestToken,
} from "./google-auth.ts";
import { parseOAuthSecret, pkceChallenge, serializeOAuthSecret } from "./oauth.ts";
import { googleConfigSchema } from "./google-config.ts";
import { patchIntegrationSecret } from "./secret.ts";

const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

/** Starts the owner's Google sign-in: PKCE S256, the verifier kept encrypted in `secret_enc`, the random `state` in `oauth_state`. */
export async function startGoogleLogin(row: Integration, redirectUri: string): Promise<{ authorizationUrl: string }> {
  const config = googleConfigSchema.parse(row.config);
  const client = googleClient(env);
  const verifier = randomToken(32);
  const state = randomToken();
  await patchIntegrationSecret(row.id, (current) => serializeOAuthSecret({ ...parseOAuthSecret(current), pending: { verifier, redirectUri } }), { oauthState: state });
  return { authorizationUrl: buildGoogleAuthorizeUrl({ clientId: client.clientId, redirectUri, state, challenge: await pkceChallenge(verifier), ...(config.email ? { loginHint: config.email } : {}) }) };
}

/** Trades the code for tokens, reads the account's email, and activates the row. */
export async function finishGoogleLogin(row: Integration, code: string): Promise<void> {
  const config = googleConfigSchema.parse(row.config);
  const pending = parseOAuthSecret(row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "").pending;
  if (!pending) throw new Error("No sign-in is in progress for this integration");
  const issued = await requestToken(googleClient(env), googleCodeRedemption({ code, redirectUri: pending.redirectUri, verifier: pending.verifier }));
  if (!issued.refresh_token) throw new Error("Google returned no refresh token; sign in again and grant the offline access");
  if (!grantsDriveRead(issued.scope ?? "")) throw new Error("Google did not grant Drive read access; tick the Drive permission on the consent screen");
  const me = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${issued.access_token}` }, signal: AbortSignal.timeout(20_000) });
  if (!me.ok) throw new Error(`Reading the signed-in account failed (${me.status})`);
  const email = ((await me.json()) as { email?: string }).email;
  if (!email) throw new Error("Google did not name the signed-in account");
  const tokens = { refreshToken: issued.refresh_token, accessToken: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1000, scope: issued.scope ?? "" };
  await patchIntegrationSecret(row.id, () => serializeOAuthSecret({ tokens }));
  await db()
    .update(integrations)
    .set({
      status: row.status === "paused" ? "paused" : "active",
      lastError: null,
      config: sql`json_set(${integrations.config}, '$.email', ${email}, '$.label', ${email})`,
      // Another account sees other files, so the old change feed position means nothing.
      ...(config.email && config.email !== email ? { cursor: {} } : {}),
    })
    .where(eq(integrations.id, row.id));
}
