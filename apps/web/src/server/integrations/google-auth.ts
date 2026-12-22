import { env } from "cloudflare:workers";
import { notSignedIn, postTokenForm, readProfile, storeRefreshedTokens, type RowLoginProvider, type OAuthSecret, type TokenResponse } from "./oauth.ts";
import type { PatchSecret } from "./secret.ts";

/** How a Google sign-in is named in what the owner reads. */
export const GOOGLE_NAME = "Google";

export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
/** What the authorize request asks consent for: Drive read access, which also covers exporting Docs and Sheets, and the account's email. */
export const GOOGLE_SCOPE = `openid email ${DRIVE_READONLY_SCOPE}`;

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const EXPIRY_SKEW_MS = 60_000;
const SIGNIN_ERRORS = new Set(["invalid_grant"]);

/** The OAuth client of the sync, a web client Terraform deploys as Worker secrets. It is never the MCP agent client. */
export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export function googleClient(env: { GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string }): GoogleClient {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error("Google Drive sync needs the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets; see infra/terraform/README.md");
  }
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
}

/** Posts to the token endpoint. `invalid_grant` means the refresh token is gone (revoked, expired, or unused too long), which only a new login fixes. */
export const requestToken = (client: GoogleClient, params: Record<string, string>, fetchImpl?: typeof fetch): Promise<TokenResponse> =>
  postTokenForm({ url: TOKEN_URL, label: GOOGLE_NAME, signinErrors: SIGNIN_ERRORS }, { client_id: client.clientId, client_secret: client.clientSecret, ...params }, fetchImpl);

export interface GoogleTokenDeps {
  client: GoogleClient;
  secret: OAuthSecret;
  patch: PatchSecret;
  now: () => number;
  fetchImpl?: typeof fetch;
}

/**
 * Access tokens for one signed-in Google account. Every write to the stored login goes through `patch`, a
 * compare-and-swap, and a run whose refresh lost the race adopts the tokens that won instead of overwriting them.
 */
export class GoogleTokens {
  private secret: OAuthSecret;

  constructor(private readonly deps: GoogleTokenDeps) {
    this.secret = deps.secret;
  }

  /** A Drive access token, refreshed when it is within a minute of expiry or when `force` says Drive refused it. */
  async access(force = false): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw notSignedIn(GOOGLE_NAME);
    if (!force && tokens.expiresAt - EXPIRY_SKEW_MS > this.deps.now()) return tokens.accessToken;
    const issued = await requestToken(this.deps.client, { grant_type: "refresh_token", refresh_token: tokens.refreshToken }, this.deps.fetchImpl);
    const stored = await storeRefreshedTokens({ patch: this.deps.patch, previous: tokens, issued, now: this.deps.now(), scopeIfUnstated: tokens.scope, provider: GOOGLE_NAME });
    this.secret = stored.secret;
    return stored.tokens.accessToken;
  }
}

/** The token-endpoint form that trades an authorization code for tokens. */
export const googleCodeRedemption = (input: { code: string; redirectUri: string; verifier: string }): Record<string, string> => ({
  grant_type: "authorization_code",
  code: input.code,
  redirect_uri: input.redirectUri,
  code_verifier: input.verifier,
});

/**
 * `access_type=offline` makes Google issue a refresh token and `prompt=consent` makes it do so on every login, not only
 * the first; without them a repeat login returns an access token alone.
 */
export function buildGoogleAuthorizeUrl(input: { clientId: string; redirectUri: string; state: string; challenge: string; loginHint?: string }): string {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    response_type: "code",
    redirect_uri: input.redirectUri,
    scope: GOOGLE_SCOPE,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    ...(input.loginHint ? { login_hint: input.loginHint } : {}),
  }).toString();
  return url.href;
}

/** Whether a granted `scope` string includes Drive read access; the consent screen lets the owner untick it. */
export const grantsDriveRead = (scope: string): boolean => scope.split(/\s+/).includes(DRIVE_READONLY_SCOPE);

const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

/** What a Google sign-in adds to the shared flow: the deployed OAuth client, a Drive grant the owner can untick, and the account's email. */
export const googleLogin: RowLoginProvider = {
  name: GOOGLE_NAME,
  accountKey: "email",
  scopeIfUnstated: "",
  authorizeUrl: ({ redirectUri, state, challenge, loginHint }) => buildGoogleAuthorizeUrl({ clientId: googleClient(env).clientId, redirectUri, state, challenge, ...(loginHint ? { loginHint } : {}) }),
  redeem: (_config, input) => requestToken(googleClient(env), googleCodeRedemption(input)),
  async identify(accessToken) {
    return (await readProfile<{ email?: string }>(USERINFO_URL, accessToken)).email;
  },
  checkGrant(issued) {
    if (!grantsDriveRead(issued.scope ?? "")) throw new Error("Google did not grant Drive read access; tick the Drive permission on the consent screen");
  },
};
