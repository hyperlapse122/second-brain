import { env } from "cloudflare:workers";
import { assertFullAccess, type Access } from "../domain/access.ts";
import { sameGithubName, type GithubAppAccess, type GithubOwner, type GithubOwners } from "../../shared/github.ts";
import { openAccountSession, type AccountSession } from "./accounts.ts";
import { GithubClient, GithubRefusal, type Installation } from "./github-api.ts";
import { githubApp, GithubTokens } from "./github-auth.ts";
import { parseOAuthSecret, SigninRequiredError } from "./oauth.ts";

const accessOf = (installation: Installation): GithubAppAccess =>
  installation.suspended_at ? "suspended" : installation.repository_selection === "selected" ? "selected" : "all";

/** The signed-in account, then every account the app is installed on, then the organizations it is not installed on. */
function mergeOwners(account: string, installations: Installation[], organizations: string[]): GithubOwner[] {
  const owners: GithubOwner[] = [{ login: account, kind: "user", installed: "none" }];
  const ownerOf = (login: string, kind: GithubOwner["kind"]) => {
    let owner = owners.find((o) => sameGithubName(o.login, login));
    if (!owner) owners.push((owner = { login, kind, installed: "none" }));
    return owner;
  };
  for (const installation of installations) {
    if (!installation.account) continue;
    ownerOf(installation.account.login, installation.account.type === "Organization" ? "organization" : "user").installed = accessOf(installation);
  }
  for (const login of organizations) ownerOf(login, "organization");
  return owners;
}

/** GitHub may not answer a GitHub App's token about organizations; the installations still name the ones that matter. */
function noOrganizations(error: unknown): string[] {
  if (error instanceof GithubRefusal && !error.rateLimited && (error.status === 403 || error.status === 404)) return [];
  throw error;
}

/** The owners a GitHub connection can mirror, as the signed-in account sees them now. */
export async function listGithubOwners(access: Access): Promise<GithubOwners> {
  assertFullAccess(access, "manage integrations");
  let session: AccountSession | undefined;
  try {
    session = await openAccountSession("github");
    const client = new GithubClient(new GithubTokens({ app: githubApp(env), secret: parseOAuthSecret(session.secret), patch: session.patchSecret, now: () => Date.now() }));
    const installations = await client.installationList();
    const organizations = await client.organizations().catch(noOrganizations);
    const slug = installations.find((i) => i.app_slug)?.app_slug;
    return {
      signedIn: true,
      account: session.account,
      owners: mergeOwners(session.account, installations, organizations),
      installUrl: slug ? `https://github.com/apps/${slug}/installations/new` : null,
    };
  } catch (error) {
    if (!(error instanceof SigninRequiredError)) throw error;
    await session?.signinLost(error.message);
    return { signedIn: false, reason: error.message };
  }
}
