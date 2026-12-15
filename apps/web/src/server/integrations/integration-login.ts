import { eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations, workspaces, type Integration } from "../db/schema.ts";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { invalid, notFound } from "../domain/errors.ts";
import { needsSignin, type SigninProvider } from "../../shared/enums.ts";

/** Registered on each provider's OAuth app as a redirect URI, so this path must not change. */
export const INTEGRATION_OAUTH_CALLBACK_PATH = "/api/integration-oauth/callback";

/** What a provider adds to the shared sign-in: the authorize URL it starts, and what it does with the code it gets back. */
interface LoginFlow {
  /** Stores the PKCE verifier and the `oauth_state` on the row, and returns where to send the owner. */
  start(row: Integration, redirectUri: string): Promise<{ authorizationUrl: string }>;
  /** Redeems the code, stores the tokens, and activates the row. Runs after the state is claimed. */
  finish(row: Integration, code: string): Promise<void>;
}

const flows: Record<SigninProvider, () => Promise<LoginFlow>> = {
  m365: async () => {
    const { startM365Login, finishM365Login } = await import("./m365-login.ts");
    return { start: startM365Login, finish: finishM365Login };
  },
  google: async () => {
    const { startGoogleLogin, finishGoogleLogin } = await import("./google-login.ts");
    return { start: startGoogleLogin, finish: finishGoogleLogin };
  },
};

const assertManage = (access: Access) => assertFullAccess(access, "manage integrations");

const flowFor = (provider: string) => {
  if (!needsSignin(provider)) throw invalid(`${provider} does not sign in through OAuth`);
  return flows[provider]();
};

/**
 * Starts (or restarts) the owner's sign-in for the row's provider. It works from every status, so a row in `signin`
 * and a working row that wants 다시 로그인 go the same way.
 */
export async function startIntegrationLogin(access: Access, id: string, origin: string): Promise<{ authorizationUrl: string }> {
  assertManage(access);
  const row = await db().select().from(integrations).where(eq(integrations.id, id)).get();
  if (!row) throw notFound(`Integration ${id}`);
  const flow = await flowFor(row.provider);
  return flow.start(row, new URL(INTEGRATION_OAUTH_CALLBACK_PATH, origin).href);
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
  try {
    await (await flowFor(row.provider)).finish(row, input.code);
    return { name: row.name };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    // The callback page shows only a fixed code, so the reason has to be on the row.
    await db().update(integrations).set({ lastError: message }).where(eq(integrations.id, row.id));
    throw invalid(`The ${row.provider} sign-in failed: ${message}`);
  }
}
