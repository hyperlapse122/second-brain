import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations, workspaces, type Integration } from "../db/schema.ts";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { decryptString, randomToken } from "../lib/crypto.ts";
import { needsSignin, type SigninProvider } from "../../shared/enums.ts";
import { parseOAuthSecret, pkceChallenge, serializeOAuthSecret, type LoginProvider } from "./oauth.ts";
import { patchIntegrationSecret } from "./secret.ts";

/** Registered on each provider's OAuth app as a redirect URI, so this path must not change. */
export const INTEGRATION_OAUTH_CALLBACK_PATH = "/api/integration-oauth/callback";

/** Loaded on demand, so a sign-in pulls in only its own provider. */
const logins: Record<SigninProvider, () => Promise<LoginProvider>> = {
  m365: async () => (await import("./m365-login.ts")).m365Login,
  google: async () => (await import("./google-auth.ts")).googleLogin,
  github: async () => (await import("./github-auth.ts")).githubLogin,
};

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

const loginFor = (provider: string) => {
  if (!needsSignin(provider)) throw invalid(`${provider} does not sign in through OAuth`);
  return logins[provider]();
};

const accountOf = (row: Integration, login: LoginProvider): string | undefined => {
  const account = row.config[login.accountKey];
  return typeof account === "string" && account ? account : undefined;
};

/**
 * Starts (or restarts) the owner's sign-in for the row's provider. It works from every status, so a row in `signin`
 * and a working row that wants 다시 로그인 go the same way.
 */
export async function startIntegrationLogin(access: Access, id: string, origin: string): Promise<{ authorizationUrl: string }> {
  assertManage(access);
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const login = await loginFor(row.provider);
  const redirectUri = new URL(INTEGRATION_OAUTH_CALLBACK_PATH, origin).href;
  const verifier = randomToken(32);
  const state = randomToken();
  const loginHint = accountOf(row, login);
  const authorizationUrl = login.authorizeUrl({ row, redirectUri, state, challenge: await pkceChallenge(verifier), ...(loginHint ? { loginHint } : {}) });
  // One UPDATE writes the verifier (encrypted, next to any tokens already there) and the state, so the callback never finds a state without its verifier.
  await patchIntegrationSecret(row.id, (current) => serializeOAuthSecret({ ...parseOAuthSecret(current), pending: { verifier, redirectUri } }), { oauthState: state });
  return { authorizationUrl };
}

/** The slug of the workspace owning the sign-in that `state` started. Read it before `finishIntegrationLogin` claims the state, so a failed sign-in can still land on its own workspace. */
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

/** The OAuth callback. Returns null when the state matches no login in progress. */
export async function finishIntegrationLogin(access: Access, input: { state: string; code: string }): Promise<{ name: string } | null> {
  assertManage(access);
  // One statement claims the state, so a duplicated callback cannot redeem the same code twice.
  const row = await db().update(integrations).set({ oauthState: null }).where(eq(integrations.oauthState, input.state)).returning().get();
  if (!row) return null;
  let name: string = row.provider;
  try {
    const login = await loginFor(row.provider);
    name = login.name;
    await completeLogin(row, login, input.code);
    return { name: row.name };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    // The callback page shows only a fixed code, so the reason has to be on the row.
    await db().update(integrations).set({ lastError: message }).where(eq(integrations.id, row.id));
    throw invalid(`The ${name} sign-in failed: ${message}`);
  }
}

/** Redeems the code, names the account, stores the tokens, and activates the row. */
async function completeLogin(row: Integration, login: LoginProvider, code: string): Promise<void> {
  const pending = parseOAuthSecret(row.secretEnc ? await decryptString(env.ENCRYPTION_KEY, row.secretEnc) : "").pending;
  if (!pending) throw new Error("No sign-in is in progress for this integration");
  const issued = await login.redeem(row, { code, redirectUri: pending.redirectUri, verifier: pending.verifier });
  if (!issued.refresh_token) throw new Error(`${login.name} returned no refresh token; sign in again and grant the offline access`);
  login.checkGrant?.(issued);
  const account = await login.identify(issued.access_token);
  if (!account) throw new Error(`${login.name} did not name the signed-in account`);
  const tokens = { refreshToken: issued.refresh_token, accessToken: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1000, scope: issued.scope ?? login.scopeIfUnstated };
  await patchIntegrationSecret(row.id, () => serializeOAuthSecret({ tokens }));
  const previous = accountOf(row, login);
  const current = await db().select({ config: integrations.config }).from(integrations).where(eq(integrations.id, row.id)).get();
  await db()
    .update(integrations)
    .set({
      // A paused row stays paused: signing in again is not the owner asking to resume.
      status: row.status === "paused" ? "paused" : "active",
      lastError: null,
      config: { ...(current?.config ?? row.config), [login.accountKey]: account, label: account },
      // Another account has another inbox, chats, and files, so the old positions mean nothing.
      ...(previous && previous !== account ? { cursor: {} } : {}),
    })
    .where(eq(integrations.id, row.id));
}
