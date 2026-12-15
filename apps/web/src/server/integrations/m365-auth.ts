import { z } from "zod";
import { toBase64Url } from "../lib/crypto.ts";
import { mailPolicySchema } from "./mail/policy.ts";
import { chatPolicySchema } from "./teams-triage.ts";
import type { PatchSecret } from "./secret.ts";

/** Thrown when the owner has to sign in again: no login yet, or Entra refused to refresh it. */
export class SigninRequiredError extends Error {
  constructor(message = "Microsoft 365 로그인이 필요합니다. 설정 → 연결에서 로그인하세요.") {
    super(message);
  }
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Plain `integrations.config` of a Microsoft 365 row: one sign-in, with a policy for each source it feeds. There is no secret in it. */
export const m365ConfigSchema = z.object({
  /** A directory GUID or a verified domain. */
  tenantId: z
    .string()
    .trim()
    .refine((v) => GUID.test(v) || DOMAIN.test(v), "tenantId must be a directory GUID or a verified domain"),
  clientId: z
    .string()
    .trim()
    .regex(GUID, "clientId must be the application's GUID"),
  /** Set at login from `/me`. */
  upn: z.string().optional(),
  label: z.string().default(""),
  mail: mailPolicySchema.prefault({}),
  chat: chatPolicySchema.prefault({}),
});
export type M365Config = z.infer<typeof m365ConfigSchema>;

export const m365TokensSchema = z.object({ refreshToken: z.string(), accessToken: z.string(), expiresAt: z.number(), scope: z.string() });

/** `secret_enc` of a Microsoft 365 row once decrypted: "" until the first login, else this as JSON. */
export const m365SecretSchema = z.object({
  tokens: m365TokensSchema.optional(),
  /** A login in progress. Its `state` lives in `integrations.oauth_state`. */
  pending: z.object({ verifier: z.string(), redirectUri: z.string() }).optional(),
});
export type M365Secret = z.infer<typeof m365SecretSchema>;

export const parseM365Secret = (plain: string): M365Secret => (plain ? m365SecretSchema.parse(JSON.parse(plain)) : {});
export const serializeM365Secret = (secret: M365Secret): string => JSON.stringify(secret);

/** The Graph permissions every login has: the mailbox and the Teams chats. A refresh requires exactly these. */
const GRAPH_SCOPES = "User.Read Mail.Read Chat.Read";

/**
 * Read access to the Outlook calendar. Only the authorize consent asks for it: a login from before it existed keeps
 * syncing mail and chats without it, and the calendar part tells the owner to sign in again. Entra v2 Graph access
 * tokens carry every Graph scope the account consented to, so a consented login reads the calendar with no change here.
 */
const CALENDAR_SCOPE = "Calendars.Read";

/**
 * Read access to the OneDrive and SharePoint files notes link to. Only the authorize consent asks for it: a login from
 * before it existed keeps syncing without it, and a read of a linked file tells the owner to sign in again.
 */
export const FILE_SCOPE = "Files.Read.All";

/**
 * One authorize request asks consent for everything the row reads: Graph (mail, chats, the calendar, and linked files),
 * Azure RMS, and the MIP sync service.
 */
export const M365_SCOPES = {
  /** What the authorize request asks consent for. */
  login: `openid profile offline_access ${GRAPH_SCOPES} ${CALENDAR_SCOPE} ${FILE_SCOPE} https://aadrm.com/user_impersonation https://syncservice.o365syncservice.com/UnifiedPolicy.User.Read`,
  /**
   * What the code redemption asks for. Entra refuses a token request whose scopes span several resources, so it names
   * Graph alone; the consent the authorize step granted for other resources stays on the refresh token.
   */
  redeem: `openid profile offline_access ${GRAPH_SCOPES}`,
  /** What a refresh asks for to get a Graph access token. */
  graph: `${GRAPH_SCOPES} offline_access`,
} as const;

const GRAPH_RESOURCE = "https://graph.microsoft.com/";
/** The OpenID scopes Entra may leave out of a token's `scope`; they say nothing about what Graph lets the token read. */
const OIDC_SCOPES = new Set(["openid", "profile", "email", "offline_access"]);
const scopeSet = (scope: string) => new Set(scope.toLowerCase().split(/\s+/).filter(Boolean).map((s) => (s.startsWith(GRAPH_RESOURCE) ? s.slice(GRAPH_RESOURCE.length) : s)));

/** Whether a token granted `granted` can do everything `wanted` asks, ignoring the OpenID scopes. */
export function coversScopes(granted: string, wanted: string): boolean {
  const have = scopeSet(granted);
  return [...scopeSet(wanted)].every((s) => OIDC_SCOPES.has(s) || have.has(s));
}
/** Entra v2 refresh tokens are multi-resource: a refresh with one resource's scope returns that resource's token. */
export const MIP_SCOPES = {
  "https://aadrm.com": "https://aadrm.com/user_impersonation",
  "https://syncservice.o365syncservice.com": "https://syncservice.o365syncservice.com/UnifiedPolicy.User.Read",
} as const;

const EXPIRY_SKEW_MS = 60_000;
/** Entra errors that only a fresh interactive login can fix. */
const SIGNIN_ERRORS = new Set(["invalid_grant", "interaction_required", "consent_required"]);

export const authorityUrl = (tenantId: string, endpoint: "authorize" | "token") =>
  `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/${endpoint}`;

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

/**
 * Posts to the token endpoint. This is a public client: the request never carries a `client_secret`, and the
 * authorization-code grant proves itself with the PKCE verifier instead.
 */
export async function requestToken(config: Pick<M365Config, "tenantId" | "clientId">, params: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<TokenResponse> {
  const response = await fetchImpl(authorityUrl(config.tenantId, "token"), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.clientId, ...params }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await response.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!response.ok || typeof json.access_token !== "string") {
    const detail = (json.error_description ?? "").split(/\r?\n/)[0]?.slice(0, 200);
    if (json.error && SIGNIN_ERRORS.has(json.error)) throw new SigninRequiredError(`Microsoft 365 로그인이 만료되었습니다 (${json.error}). 다시 로그인하세요.`);
    throw new Error(`Microsoft sign-in service refused the request (${json.error ?? response.status})${detail ? `: ${detail}` : ""}`);
  }
  return { access_token: json.access_token, expires_in: Number(json.expires_in) || 3600, ...(json.refresh_token ? { refresh_token: json.refresh_token } : {}), ...(json.scope ? { scope: json.scope } : {}) };
}

export interface M365TokenDeps {
  config: Pick<M365Config, "tenantId" | "clientId">;
  /** The decrypted secret this run read. */
  secret: M365Secret;
  patch: PatchSecret;
  now: () => number;
  fetchImpl?: typeof fetch;
}

/**
 * Access tokens for one signed-in Microsoft 365 account. Every write to the stored login goes through `patch`,
 * a compare-and-swap, and a run whose refresh lost the race adopts the tokens that won instead of overwriting them.
 */
export class M365Tokens {
  private secret: M365Secret;

  constructor(private readonly deps: M365TokenDeps) {
    this.secret = deps.secret;
  }

  /** The scopes the stored access token was granted; empty when no token is stored. */
  get grantedScope(): string {
    return this.secret.tokens?.scope ?? "";
  }

  /**
   * A Graph access token, refreshed when it is within a minute of expiry, when `force` says Graph refused it, or when it
   * lacks a scope the row needs now (a login from before mail and chats shared one row). Consent is per user and app,
   * not per token, so a refresh can widen the scopes without a new login as long as the account consented to them.
   */
  async graph(force = false): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw new SigninRequiredError();
    const covered = coversScopes(tokens.scope, M365_SCOPES.graph);
    if (!force && covered && tokens.expiresAt - EXPIRY_SKEW_MS > this.deps.now()) return tokens.accessToken;
    const issued = await requestToken(this.deps.config, { grant_type: "refresh_token", refresh_token: tokens.refreshToken, scope: M365_SCOPES.graph }, this.deps.fetchImpl);
    const next = {
      refreshToken: issued.refresh_token ?? tokens.refreshToken,
      accessToken: issued.access_token,
      expiresAt: this.deps.now() + issued.expires_in * 1000,
      // A reply without `scope` granted what was asked (RFC 6749 §5.1).
      scope: issued.scope ?? M365_SCOPES.graph,
    };
    const stored = parseM365Secret(
      await this.deps.patch((current) => {
        const latest = parseM365Secret(current);
        // Another run refreshed since this one read the secret: its tokens stay.
        if (latest.tokens && latest.tokens.accessToken !== tokens.accessToken) return current;
        return serializeM365Secret({ ...latest, tokens: next });
      }),
    );
    this.secret = stored;
    if (!stored.tokens) throw new SigninRequiredError();
    // Entra issued this run a token without a scope the row needs: only a new login can ask the account to consent to it.
    // A token another run stored is not judged here; if it lacks a scope, the next call refreshes again.
    if (stored.tokens.accessToken === next.accessToken && !coversScopes(next.scope, M365_SCOPES.graph)) throw new SigninRequiredError("Microsoft 365 권한이 부족합니다. 메일과 Teams 채팅을 함께 읽도록 다시 로그인하세요.");
    return stored.tokens.accessToken;
  }

  /** An access token for another resource (Azure RMS, the MIP sync service) from the same refresh token. */
  async resource(scope: string): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw new SigninRequiredError();
    const issued = await requestToken(this.deps.config, { grant_type: "refresh_token", refresh_token: tokens.refreshToken, scope }, this.deps.fetchImpl);
    const rotated = issued.refresh_token;
    if (rotated && rotated !== tokens.refreshToken) {
      this.secret = parseM365Secret(
        await this.deps.patch((current) => {
          const latest = parseM365Secret(current);
          // Keep the rotation only if nobody rotated first; otherwise the newer refresh token is already stored.
          if (!latest.tokens || latest.tokens.refreshToken !== tokens.refreshToken) return current;
          return serializeM365Secret({ ...latest, tokens: { ...latest.tokens, refreshToken: rotated } });
        }),
      );
    }
    return issued.access_token;
  }
}

/** The token-endpoint form that trades an authorization code for tokens. */
export const codeRedemption = (input: { code: string; redirectUri: string; verifier: string; scope: string }): Record<string, string> => ({
  grant_type: "authorization_code",
  code: input.code,
  redirect_uri: input.redirectUri,
  code_verifier: input.verifier,
  scope: input.scope,
});

/** PKCE S256: the challenge is the base64url SHA-256 of the verifier (RFC 7636). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

export function buildAuthorizeUrl(input: { tenantId: string; clientId: string; redirectUri: string; state: string; challenge: string; scope: string; loginHint?: string }): string {
  const url = new URL(authorityUrl(input.tenantId, "authorize"));
  url.search = new URLSearchParams({
    client_id: input.clientId,
    response_type: "code",
    redirect_uri: input.redirectUri,
    response_mode: "query",
    scope: input.scope,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    // 다시 로그인 really asks again (another account, new consent) instead of quietly reusing the browser's session.
    prompt: "select_account",
    ...(input.loginHint ? { login_hint: input.loginHint } : {}),
  }).toString();
  return url.href;
}
