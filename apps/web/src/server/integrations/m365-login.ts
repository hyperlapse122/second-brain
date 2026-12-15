import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations, workspaces, type Integration } from "../db/schema.ts";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { isM365Provider, type M365Provider } from "../../shared/enums.ts";
import { decryptString, randomToken } from "../lib/crypto.ts";
import { buildAuthorizeUrl, codeRedemption, M365_SCOPES, m365ConfigSchema, parseM365Secret, pkceChallenge, requestToken, serializeM365Secret } from "./m365-auth.ts";
import { GRAPH } from "./m365-graph.ts";
import { patchIntegrationSecret } from "./secret.ts";

/** Registered on the Entra app as a public-client redirect URI, so this path must not change. */
export const INTEGRATION_OAUTH_CALLBACK_PATH = "/api/integration-oauth/callback";

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

async function loadM365(id: string): Promise<Integration & { provider: M365Provider }> {
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  if (!isM365Provider(row.provider)) throw invalid("This integration does not sign in with Microsoft");
  return { ...row, provider: row.provider };
}

/**
 * Starts (or restarts) the owner's Microsoft sign-in: PKCE S256, with the verifier kept encrypted in `secret_enc`
 * next to any tokens already there, and the random `state` in `oauth_state` for the callback to find the row.
 * It works from every status, so a row in `signin` and a working row that wants 다시 로그인 go the same way.
 */
export async function startM365Login(access: Access, id: string, origin: string): Promise<{ authorizationUrl: string }> {
  assertManage(access);
  const row = await loadM365(id);
  const config = m365ConfigSchema.parse(row.config);
  const verifier = randomToken(32);
  const state = randomToken();
  const redirectUri = new URL(INTEGRATION_OAUTH_CALLBACK_PATH, origin).href;
  // One UPDATE writes the verifier and the state, so the callback never finds a state without its verifier.
  await patchIntegrationSecret(id, (current) => serializeM365Secret({ ...parseM365Secret(current), pending: { verifier, redirectUri } }), { oauthState: state });
  return {
    authorizationUrl: buildAuthorizeUrl({ tenantId: config.tenantId, clientId: config.clientId, redirectUri, state, challenge: await pkceChallenge(verifier), scope: M365_SCOPES[row.provider].login, ...(config.upn ? { loginHint: config.upn } : {}) }),
  };
}

/** The slug of the workspace owning the sign-in that `state` started. Read it before `finishM365Login` claims the state, so a failed sign-in can still land on its own workspace. */
export async function workspaceSlugForOAuthState(access: Access, state: string): Promise<string | null> {
  assertManage(access);
  const row = await db()
    .select({ slug: workspaces.slug })
    .from(integrations)
    .innerJoin(workspaces, eq(workspaces.id, integrations.workspaceId))
    .where(eq(integrations.oauthState, state))
    .get();
  return row?.slug ?? null;
}

/**
 * The OAuth callback: trades the code for tokens (no client secret; the PKCE verifier proves the request), reads the
 * account's UPN from `/me`, and activates the row. Returns the row's name and its workspace slug, or null when the state matches no login in progress.
 */
export async function finishM365Login(access: Access, input: { state: string; code: string }): Promise<{ name: string; workspaceSlug: string } | null> {
  assertManage(access);
  // One statement claims the state, so a duplicated callback cannot redeem the same code twice.
  const row = await db().update(integrations).set({ oauthState: null }).where(eq(integrations.oauthState, input.state)).returning().get();
  if (!row) return null;
  try {
    if (!isM365Provider(row.provider)) throw new Error("This integration does not sign in with Microsoft");
    const scopes = M365_SCOPES[row.provider];
    const config = m365ConfigSchema.parse(row.config);
    const pending = parseM365Secret(row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "").pending;
    if (!pending) throw new Error("No sign-in is in progress for this integration");
    const issued = await requestToken(config, codeRedemption({ code: input.code, redirectUri: pending.redirectUri, verifier: pending.verifier, scope: scopes.redeem }));
    if (!issued.refresh_token) throw new Error("Microsoft returned no refresh token; the offline_access consent is missing");
    const me = await fetch(`${GRAPH}/me?$select=userPrincipalName,mail`, { headers: { authorization: `Bearer ${issued.access_token}` }, signal: AbortSignal.timeout(20_000) });
    if (!me.ok) throw new Error(`Reading the signed-in account failed (${me.status})`);
    const profile = (await me.json()) as { userPrincipalName?: string; mail?: string };
    const upn = profile.userPrincipalName ?? profile.mail;
    if (!upn) throw new Error("Microsoft did not name the signed-in account");
    const tokens = { refreshToken: issued.refresh_token, accessToken: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1000, scope: issued.scope ?? scopes.redeem };
    await patchIntegrationSecret(row.id, () => serializeM365Secret({ tokens }));
    await db()
      .update(integrations)
      .set({
        // A paused row stays paused: signing in again is not the owner asking to resume.
        status: row.status === "paused" ? "paused" : "active",
        lastError: null,
        config: sql`json_set(${integrations.config}, '$.upn', ${upn}, '$.label', ${upn})`,
        // Another account has another inbox, so the old position means nothing.
        ...(config.upn && config.upn !== upn ? { cursor: {} } : {}),
      })
      .where(eq(integrations.id, row.id));
    const workspace = await db().select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, row.workspaceId)).get();
    if (!workspace) throw notFound(`Workspace ${row.workspaceId}`);
    return { name: row.name, workspaceSlug: workspace.slug };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    // The callback page shows only a fixed code, so the reason has to be on the row.
    await db().update(integrations).set({ lastError: message }).where(eq(integrations.id, row.id));
    throw invalid(`The Microsoft sign-in failed: ${message}`);
  }
}
