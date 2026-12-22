import { env } from "cloudflare:workers";
import { notSignedIn, parseOAuthSecret, postTokenForm, readProfile, SigninRequiredError, storeRefreshedTokens, type LoginProvider, type OAuthSecret, type StoredTokens, type TokenResponse } from "./oauth.ts";
import type { PatchSecret } from "./secret.ts";

export const GITHUB_NAME = "GitHub";

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const EXPIRY_SKEW_MS = 60_000;
const SIGNIN_ERRORS = new Set(["bad_refresh_token"]);

/** The GitHub App the owner signs in through. Its permissions, not OAuth scopes, decide what a token can read. */
interface GithubApp {
  clientId: string;
  clientSecret: string;
}

/** `GH_APP_`, because GitHub Actions refuses a secret whose name starts with `GITHUB_`. */
export function githubApp(env: { GH_APP_CLIENT_ID?: string; GH_APP_CLIENT_SECRET?: string }): GithubApp {
  if (!env.GH_APP_CLIENT_ID || !env.GH_APP_CLIENT_SECRET) {
    throw new Error("GitHub sync needs the GH_APP_CLIENT_ID and GH_APP_CLIENT_SECRET secrets; see infra/terraform/README.md");
  }
  return { clientId: env.GH_APP_CLIENT_ID, clientSecret: env.GH_APP_CLIENT_SECRET };
}

const requestToken = (app: GithubApp, params: Record<string, string>): Promise<TokenResponse> =>
  postTokenForm({ url: TOKEN_URL, label: GITHUB_NAME, signinErrors: SIGNIN_ERRORS }, { client_id: app.clientId, client_secret: app.clientSecret, ...params });

/**
 * How often a refused refresh reads the stored login again, and how long it waits between reads, for the run that used
 * the refresh token first to store what it got.
 */
export const REFUSED_REFRESH_READS = 5;
const REFUSED_REFRESH_WAIT_MS = 2000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface GithubTokenDeps {
  app: GithubApp;
  secret: OAuthSecret;
  patch: PatchSecret;
  now: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Access tokens for one signed-in GitHub account. GitHub's refresh token works once: using it voids it and the access
 * token before it. So when a cron run and a dashboard run refresh together, the second is refused, and it adopts the
 * tokens the first stored instead of asking the owner to sign in.
 */
export class GithubTokens {
  private secret: OAuthSecret;
  private refreshing: Promise<OAuthSecret> | undefined;

  constructor(private readonly deps: GithubTokenDeps) {
    this.secret = deps.secret;
  }

  /** An access token, refreshed when it is within a minute of expiry or when `force` says GitHub refused it. */
  async access(force = false): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw notSignedIn(GITHUB_NAME);
    if (!force && tokens.expiresAt - EXPIRY_SKEW_MS > this.deps.now()) return tokens.accessToken;
    // Requests of one run that find the token expired together share one refresh.
    this.refreshing ??= this.refresh(tokens).finally(() => (this.refreshing = undefined));
    this.secret = await this.refreshing;
    return this.secret.tokens!.accessToken;
  }

  private async refresh(tokens: StoredTokens): Promise<OAuthSecret> {
    let issued: TokenResponse;
    try {
      issued = await requestToken(this.deps.app, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    } catch (error) {
      if (!(error instanceof SigninRequiredError)) throw error;
      return this.adoptWinner(tokens, error);
    }
    return (await storeRefreshedTokens({ patch: this.deps.patch, previous: tokens, issued, now: this.deps.now(), scopeIfUnstated: tokens.scope, provider: GITHUB_NAME })).secret;
  }

  /** The login another run stored after using the refresh token `spent`; `refusal` when none ever appears. */
  private async adoptWinner(spent: StoredTokens, refusal: SigninRequiredError): Promise<OAuthSecret> {
    for (let read = 1; ; read++) {
      const latest = parseOAuthSecret(await this.deps.patch((current) => current));
      if (latest.tokens && latest.tokens.refreshToken !== spent.refreshToken) return latest;
      if (read === REFUSED_REFRESH_READS) throw refusal;
      await (this.deps.wait ?? sleep)(REFUSED_REFRESH_WAIT_MS);
    }
  }
}

/** What a GitHub sign-in adds to the shared flow: the deployed GitHub App and the account's login name. */
export const githubLogin: LoginProvider = {
  name: GITHUB_NAME,
  scopeIfUnstated: "",
  authorizeUrl({ redirectUri, state, challenge, loginHint }) {
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: githubApp(env).clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      ...(loginHint ? { login: loginHint } : {}),
    }).toString();
    return url.href;
  },
  redeem: (_config, { code, redirectUri, verifier }) => requestToken(githubApp(env), { code, redirect_uri: redirectUri, code_verifier: verifier }),
  async identify(accessToken) {
    return (await readProfile<{ login?: string }>("https://api.github.com/user", accessToken)).login;
  },
};
