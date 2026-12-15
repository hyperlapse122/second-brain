import { z } from "zod";
import { driveSourcesSchema } from "../../shared/drive.ts";
import { SigninRequiredError, pkceChallenge, type TokenResponse } from "./m365-auth.ts";
import type { PatchSecret } from "./secret.ts";

export { pkceChallenge, SigninRequiredError };

/** Plain `integrations.config` of a Google row: the account, and which Drive files it mirrors. There is no secret in it. */
export const googleConfigSchema = z.object({
  /** Set at login from the signed-in account. */
  email: z.string().optional(),
  label: z.string().default(""),
  sources: driveSourcesSchema.default([{ kind: "shared" }]),
});
export type GoogleConfig = z.infer<typeof googleConfigSchema>;

/** What `updateIntegration` takes for a Google row: the new selectors, which replace the old ones whole. */
export const drivePatchSchema = z.object({ sources: driveSourcesSchema });
export type DrivePatch = z.infer<typeof drivePatchSchema>;

export const googleTokensSchema = z.object({ refreshToken: z.string(), accessToken: z.string(), expiresAt: z.number(), scope: z.string() });

/** `secret_enc` of a Google row once decrypted: "" until the first login, else this as JSON. */
export const googleSecretSchema = z.object({
  tokens: googleTokensSchema.optional(),
  /** A login in progress. Its `state` lives in `integrations.oauth_state`. */
  pending: z.object({ verifier: z.string(), redirectUri: z.string() }).optional(),
});
export type GoogleSecret = z.infer<typeof googleSecretSchema>;

export const parseGoogleSecret = (plain: string): GoogleSecret => (plain ? googleSecretSchema.parse(JSON.parse(plain)) : {});
export const serializeGoogleSecret = (secret: GoogleSecret): string => JSON.stringify(secret);

export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
/** What the authorize request asks consent for: Drive read access, which also covers exporting Docs and Sheets, and the account's email. */
export const GOOGLE_SCOPE = `openid email ${DRIVE_READONLY_SCOPE}`;

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const EXPIRY_SKEW_MS = 60_000;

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
export async function requestToken(client: GoogleClient, params: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<TokenResponse> {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...params }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await response.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!response.ok || typeof json.access_token !== "string") {
    if (json.error === "invalid_grant") throw new SigninRequiredError("Google 로그인이 만료되었거나 취소되었습니다 (invalid_grant). 설정 → 연결에서 다시 로그인하세요.");
    const detail = (json.error_description ?? "").split(/\r?\n/)[0]?.slice(0, 200);
    throw new Error(`Google sign-in service refused the request (${json.error ?? response.status})${detail ? `: ${detail}` : ""}`);
  }
  return { access_token: json.access_token, expires_in: Number(json.expires_in) || 3600, ...(json.refresh_token ? { refresh_token: json.refresh_token } : {}), ...(json.scope ? { scope: json.scope } : {}) };
}

export interface GoogleTokenDeps {
  client: GoogleClient;
  /** The decrypted secret this run read. */
  secret: GoogleSecret;
  patch: PatchSecret;
  now: () => number;
  fetchImpl?: typeof fetch;
}

/**
 * Access tokens for one signed-in Google account. Every write to the stored login goes through `patch`, a
 * compare-and-swap, and a run whose refresh lost the race adopts the tokens that won instead of overwriting them.
 */
export class GoogleTokens {
  private secret: GoogleSecret;

  constructor(private readonly deps: GoogleTokenDeps) {
    this.secret = deps.secret;
  }

  /** A Drive access token, refreshed when it is within a minute of expiry or when `force` says Drive refused it. */
  async access(force = false): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw new SigninRequiredError("Google 로그인이 필요합니다. 설정 → 연결에서 로그인하세요.");
    if (!force && tokens.expiresAt - EXPIRY_SKEW_MS > this.deps.now()) return tokens.accessToken;
    const issued = await requestToken(this.deps.client, { grant_type: "refresh_token", refresh_token: tokens.refreshToken }, this.deps.fetchImpl);
    const next = {
      refreshToken: issued.refresh_token ?? tokens.refreshToken,
      accessToken: issued.access_token,
      expiresAt: this.deps.now() + issued.expires_in * 1000,
      scope: issued.scope ?? tokens.scope,
    };
    const stored = parseGoogleSecret(
      await this.deps.patch((current) => {
        const latest = parseGoogleSecret(current);
        // Another run refreshed since this one read the secret: its tokens stay.
        if (latest.tokens && latest.tokens.accessToken !== tokens.accessToken) return current;
        return serializeGoogleSecret({ ...latest, tokens: next });
      }),
    );
    this.secret = stored;
    if (!stored.tokens) throw new SigninRequiredError("Google 로그인이 필요합니다. 설정 → 연결에서 로그인하세요.");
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
