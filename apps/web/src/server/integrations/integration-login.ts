import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { accountConnections, integrations, workspaces, type AccountConnection, type Integration } from "../db/schema.ts";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { decryptString, randomToken } from "../lib/crypto.ts";
import { ACCOUNT_PROVIDER_NAMES, needsSignin, usesAccountLogin, type AccountProvider, type SigninProvider } from "../../shared/enums.ts";
import type { LoginSite } from "../../shared/oauth-landing.ts";
import { parseOAuthSecret, pkceChallenge, serializeOAuthSecret, type LoginProvider, type RowLoginProvider } from "./oauth.ts";
import { finishAccountSecret, isConnection, patchAccountSecret, patchIntegrationSecret } from "./secret.ts";

/** Registered on each provider's OAuth app as a redirect URI, so this path must not change. */
export const INTEGRATION_OAUTH_CALLBACK_PATH = "/api/integration-oauth/callback";

/** Loaded on demand, so a sign-in pulls in only its own provider. */
const rowLogins: Record<Exclude<SigninProvider, AccountProvider>, () => Promise<RowLoginProvider>> = {
  m365: async () => (await import("./m365-login.ts")).m365Login,
  google: async () => (await import("./google-auth.ts")).googleLogin,
};
const accountLogins: Record<AccountProvider, () => Promise<LoginProvider>> = {
  github: async () => (await import("./github-auth.ts")).githubLogin,
};

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

const loginFor = (provider: string) => {
  if (!needsSignin(provider)) throw invalid(`${provider} does not sign in through OAuth`);
  if (usesAccountLogin(provider)) throw invalid(`${ACCOUNT_PROVIDER_NAMES[provider]} signs in once for every workspace, under 설정 → 계정`);
  return rowLogins[provider]();
};

const accountOf = (row: Integration, login: RowLoginProvider): string | undefined => {
  const account = row.config[login.accountKey];
  return typeof account === "string" && account ? account : undefined;
};

/** What starting a sign-in yields: where to send the owner, and what to store before they leave. */
async function authorize(login: LoginProvider, input: { config: Record<string, unknown>; loginHint: string | undefined; origin: string }) {
  const redirectUri = new URL(INTEGRATION_OAUTH_CALLBACK_PATH, input.origin).href;
  const verifier = randomToken(32);
  const state = randomToken();
  const challenge = await pkceChallenge(verifier);
  const authorizationUrl = login.authorizeUrl({ config: input.config, redirectUri, state, challenge, ...(input.loginHint ? { loginHint: input.loginHint } : {}) });
  const remember = (current: string) => serializeOAuthSecret({ ...parseOAuthSecret(current), pending: { verifier, redirectUri } });
  return { authorizationUrl, state, remember };
}

/**
 * Redeems the code against the sign-in pending in `secretEnc`. `settle` puts the tokens in the stored secret and keeps
 * a sign-in the owner started meanwhile, whose callback still has to find its verifier.
 */
async function redeem(login: LoginProvider, input: { config: Record<string, unknown>; secretEnc: string; code: string }): Promise<{ account: string; settle: (current: string) => string }> {
  const pending = parseOAuthSecret(input.secretEnc ? await decryptString(env.ENCRYPTION_KEY, input.secretEnc) : "").pending;
  if (!pending) throw new Error("No sign-in is in progress");
  const issued = await login.redeem(input.config, { code: input.code, redirectUri: pending.redirectUri, verifier: pending.verifier });
  if (!issued.refresh_token) throw new Error(`${login.name} returned no refresh token; sign in again and grant the offline access`);
  login.checkGrant?.(issued);
  const account = await login.identify(issued.access_token);
  if (!account) throw new Error(`${login.name} did not name the signed-in account`);
  const tokens = { refreshToken: issued.refresh_token, accessToken: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1000, scope: issued.scope ?? login.scopeIfUnstated };
  const settle = (current: string) => {
    const latest = parseOAuthSecret(current).pending;
    return serializeOAuthSecret({ tokens, ...(latest && latest.verifier !== pending.verifier ? { pending: latest } : {}) });
  };
  return { account, settle };
}

/**
 * Starts (or restarts) the owner's sign-in for the row's provider. It works from every status, so a row in `signin`
 * and a working row that wants 다시 로그인 go the same way.
 */
export async function startIntegrationLogin(access: Access, id: string, origin: string): Promise<{ authorizationUrl: string }> {
  assertManage(access);
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const login = await loginFor(row.provider);
  const { authorizationUrl, state, remember } = await authorize(login, { config: row.config, loginHint: accountOf(row, login), origin });
  // One UPDATE writes the verifier (encrypted, next to any tokens already there) and the state, so the callback never finds a state without its verifier.
  await patchIntegrationSecret(row.id, remember, { oauthState: state });
  return { authorizationUrl };
}

/** Starts (or restarts) the owner's one sign-in to an account provider, which every workspace then shares. */
export async function startAccountLogin(access: Access, provider: AccountProvider, origin: string): Promise<{ authorizationUrl: string }> {
  assertManage(access);
  const login = await accountLogins[provider]();
  // An existing connection is written over with its own key, because only a written row is returned.
  const connection = await db().insert(accountConnections).values({ provider }).onConflictDoUpdate({ target: accountConnections.provider, set: { provider } }).returning().get();
  const { authorizationUrl, state, remember } = await authorize(login, { config: {}, loginHint: connection.account ?? undefined, origin });
  await patchAccountSecret(connection, remember, { oauthState: state });
  return { authorizationUrl };
}

/** Where the sign-in that `state` started was made from. Read it before `finishLogin` claims the state, so a failed sign-in can still land there. */
export async function loginSiteForOAuthState(access: Access, state: string): Promise<LoginSite | null> {
  assertManage(access);
  const account = await db().select({ provider: accountConnections.provider }).from(accountConnections).where(eq(accountConnections.oauthState, state)).get();
  if (account) return { kind: "account" };
  const row = await db()
    .select({ slug: workspaces.slug })
    .from(integrations)
    .innerJoin(workspaces, eq(workspaces.id, integrations.workspaceId))
    .where(eq(integrations.oauthState, state))
    .get();
  return row ? { kind: "workspace", slug: row.slug } : null;
}

/** The OAuth callback. Returns null when the state matches no login in progress. */
export async function finishLogin(access: Access, input: { state: string; code: string }): Promise<{ name: string } | null> {
  assertManage(access);
  // One statement claims the state, so a duplicated callback cannot redeem the same code twice.
  const row = await db().update(integrations).set({ oauthState: null }).where(eq(integrations.oauthState, input.state)).returning().get();
  if (row) return finishRowLogin(row, input.code);
  const connection = await db().update(accountConnections).set({ oauthState: null }).where(eq(accountConnections.oauthState, input.state)).returning().get();
  return connection ? finishAccountLogin(connection, input.code) : null;
}

/** The callback page shows only a fixed code, so a failed sign-in records its reason where the owner sees the login. */
async function recordFailure(name: string, error: unknown, record: (lastError: string) => Promise<unknown>): Promise<never> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  await record(message);
  throw invalid(`The ${name} sign-in failed: ${message}`);
}

/** Redeems the code, stores the tokens on the row, and activates it. */
async function finishRowLogin(row: Integration, code: string): Promise<{ name: string }> {
  let name: string = row.provider;
  try {
    const login = await loginFor(row.provider);
    name = login.name;
    const { account, settle } = await redeem(login, { config: row.config, secretEnc: row.secretEnc, code });
    await patchIntegrationSecret(row.id, settle);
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
    return { name: row.name };
  } catch (error) {
    return recordFailure(name, error, (lastError) => db().update(integrations).set({ lastError }).where(eq(integrations.id, row.id)));
  }
}

/** Redeems the code and stores the tokens on the account connection, which puts the provider's rows back to work. */
async function finishAccountLogin(connection: AccountConnection, code: string): Promise<{ name: string }> {
  const { provider } = connection;
  const name = ACCOUNT_PROVIDER_NAMES[provider];
  try {
    const login = await accountLogins[provider]();
    const { account, settle } = await redeem(login, { config: {}, secretEnc: connection.secretEnc, code });
    // First, so a crash in between leaves no row behind: until the connection is active, no row of the provider runs.
    await db()
      .update(integrations)
      .set({ status: "active", lastError: null })
      .where(and(eq(integrations.provider, provider), eq(integrations.status, "signin")));
    await finishAccountSecret(connection, settle, account);
    return { name };
  } catch (error) {
    return recordFailure(name, error, (lastError) => db().update(accountConnections).set({ lastError }).where(isConnection(connection)));
  }
}
