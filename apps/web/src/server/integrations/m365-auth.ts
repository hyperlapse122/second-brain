import { z } from "zod";
import { mailPolicySchema } from "./mail/policy.ts";
import { notSignedIn, postTokenForm, parseOAuthSecret, serializeOAuthSecret, storeRefreshedTokens, type OAuthSecret, type TokenResponse } from "./oauth.ts";
import { chatPolicySchema } from "./teams-triage.ts";
import type { PatchSecret } from "./secret.ts";

/** How a Microsoft sign-in is named in what the owner reads. */
export const M365_NAME = "Microsoft 365";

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

/** The Graph permissions the code redemption asks for: sign-in, the mailbox, and the Teams chats. */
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
  /**
   * What a refresh asks for to get a Graph access token. No part's scope is named: the access token carries every Graph
   * scope the account consented to, so a part whose consent is missing fails alone instead of failing the refresh.
   */
  graph: "User.Read offline_access",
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

/** Why a part was skipped or refused for lack of consent to its Graph scope. `label` names the part for the owner. */
export const partNotGrantedMessage = (label: string) => `이 Microsoft 365 로그인에는 ${label} 읽기 권한이 아직 허용되지 않았어요. 설정 → 연결에서 다시 로그인하면 허용됩니다.`;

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

/**
 * Posts to the token endpoint. This is a public client: the request never carries a `client_secret`, and the
 * authorization-code grant proves itself with the PKCE verifier instead.
 */
export const requestToken = (config: Pick<M365Config, "tenantId" | "clientId">, params: Record<string, string>, fetchImpl?: typeof fetch): Promise<TokenResponse> =>
  postTokenForm({ url: authorityUrl(config.tenantId, "token"), label: M365_NAME, signinErrors: SIGNIN_ERRORS }, { client_id: config.clientId, ...params }, fetchImpl);

export interface M365TokenDeps {
  config: Pick<M365Config, "tenantId" | "clientId">;
  /** The decrypted secret this run read. */
  secret: OAuthSecret;
  patch: PatchSecret;
  now: () => number;
  fetchImpl?: typeof fetch;
}

/**
 * Access tokens for one signed-in Microsoft 365 account. Every write to the stored login goes through `patch`,
 * a compare-and-swap, and a run whose refresh lost the race adopts the tokens that won instead of overwriting them.
 */
export class M365Tokens {
  private secret: OAuthSecret;

  constructor(private readonly deps: M365TokenDeps) {
    this.secret = deps.secret;
  }

  /** The login as stored now, after any refresh this run made. */
  get stored(): OAuthSecret {
    return this.secret;
  }

  /** The scopes the stored access token was granted; empty when no token is stored. */
  get grantedScope(): string {
    return this.secret.tokens?.scope ?? "";
  }

  /**
   * A Graph access token, refreshed when it is within a minute of expiry or when `force` says Graph refused it.
   * `grantedScope` is current once this returns, so a caller can check what the account consented to.
   */
  async graph(force = false): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw notSignedIn(M365_NAME);
    if (!force && tokens.expiresAt - EXPIRY_SKEW_MS > this.deps.now()) return tokens.accessToken;
    const issued = await requestToken(this.deps.config, { grant_type: "refresh_token", refresh_token: tokens.refreshToken, scope: M365_SCOPES.graph }, this.deps.fetchImpl);
    // A reply without `scope` granted what was asked (RFC 6749 §5.1), which names no resource scope to learn from, so the stored scope stays.
    const stored = await storeRefreshedTokens({ patch: this.deps.patch, previous: tokens, issued, now: this.deps.now(), scopeIfUnstated: tokens.scope, provider: M365_NAME });
    this.secret = stored.secret;
    return stored.tokens.accessToken;
  }

  /** An access token for another resource (Azure RMS, the MIP sync service) from the same refresh token. */
  async resource(scope: string): Promise<string> {
    const tokens = this.secret.tokens;
    if (!tokens) throw notSignedIn(M365_NAME);
    const issued = await requestToken(this.deps.config, { grant_type: "refresh_token", refresh_token: tokens.refreshToken, scope }, this.deps.fetchImpl);
    const rotated = issued.refresh_token;
    if (rotated && rotated !== tokens.refreshToken) {
      this.secret = parseOAuthSecret(
        await this.deps.patch((current) => {
          const latest = parseOAuthSecret(current);
          // Keep the rotation only if nobody rotated first; otherwise the newer refresh token is already stored.
          if (!latest.tokens || latest.tokens.refreshToken !== tokens.refreshToken) return current;
          return serializeOAuthSecret({ ...latest, tokens: { ...latest.tokens, refreshToken: rotated } });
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
