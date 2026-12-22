import { z } from "zod";
import { usesAccountLogin } from "../../shared/enums.ts";
import { toBase64Url } from "../lib/crypto.ts";
import type { PatchSecret } from "./secret.ts";
import { timeoutSignal } from "./types.ts";

/** Names this app to a provider. GitHub refuses a request without one, and a Worker sends none by itself. */
export const USER_AGENT = "second-brain";

/** Thrown when the owner has to sign in again: no login yet, or the provider refused to refresh it. */
export class SigninRequiredError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** A request that never got an answer: the connection failed or timed out. */
export class NetworkError extends Error {
  constructor(
    cause: unknown,
    /** Whether the request was a call to the provider's API or a token request; a failing token request says nothing about one file. */
    readonly during: "api" | "token",
  ) {
    super(`Network error: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** Where the owner signs in: once for every workspace on the account page, otherwise on the connection itself. */
const signinPage = (provider: string) => (usesAccountLogin(provider.toLowerCase()) ? "설정 → 계정" : "설정 → 연결");

/** The error for a row that has no usable login, naming the provider the owner signs in to. */
export const notSignedIn = (provider: string) => new SigninRequiredError(`${provider} 로그인이 필요합니다. ${signinPage(provider)}에서 로그인하세요.`);

/** PKCE S256: the challenge is the base64url SHA-256 of the verifier (RFC 7636). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

export const tokensSchema = z.object({ refreshToken: z.string(), accessToken: z.string(), expiresAt: z.number(), scope: z.string() });
export type StoredTokens = z.infer<typeof tokensSchema>;

/** `secret_enc` of an OAuth login once decrypted: "" until the first login, else this as JSON. */
export const oauthSecretSchema = z.object({
  tokens: tokensSchema.optional(),
  /** A login in progress. Its `state` lives in the same row's `oauth_state`. */
  pending: z.object({ verifier: z.string(), redirectUri: z.string() }).optional(),
});
export type OAuthSecret = z.infer<typeof oauthSecretSchema>;

export const parseOAuthSecret = (plain: string): OAuthSecret => (plain ? oauthSecretSchema.parse(JSON.parse(plain)) : {});
export const serializeOAuthSecret = (secret: OAuthSecret): string => JSON.stringify(secret);

export interface TokenEndpoint {
  url: string;
  /** Names the provider in errors: "Google". */
  label: string;
  /** The error codes that only a new login fixes. */
  signinErrors: ReadonlySet<string>;
}

/** Posts a form to a token endpoint. A sign-in error becomes a `SigninRequiredError`; any other refusal a plain one. */
export async function postTokenForm(endpoint: TokenEndpoint, form: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<TokenResponse> {
  const response = await fetchImpl(endpoint.url, {
    method: "POST",
    // GitHub answers a token request with a form unless JSON is asked for.
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": USER_AGENT },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(20_000),
  }).catch((error: unknown) => {
    throw new NetworkError(error, "token");
  });
  const json = (await response.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string; error_description?: string };
  if (!response.ok || typeof json.access_token !== "string") {
    const detail = (json.error_description ?? "").split(/\r?\n/)[0]?.slice(0, 200);
    if (json.error && endpoint.signinErrors.has(json.error)) throw new SigninRequiredError(`${endpoint.label} 로그인이 만료되었습니다 (${json.error}). ${signinPage(endpoint.label)}에서 다시 로그인하세요.`);
    throw new Error(`${endpoint.label} sign-in service refused the request (${json.error ?? response.status})${detail ? `: ${detail}` : ""}`);
  }
  return { access_token: json.access_token, expires_in: Number(json.expires_in) || 3600, ...(json.refresh_token ? { refresh_token: json.refresh_token } : {}), ...(json.scope ? { scope: json.scope } : {}) };
}

/**
 * Stores the tokens a refresh issued through `patch`, a compare-and-swap. A run whose refresh lost the race adopts the
 * tokens that won instead of overwriting them.
 */
export async function storeRefreshedTokens(input: {
  patch: PatchSecret;
  /** The tokens this run refreshed from. */
  previous: StoredTokens;
  issued: TokenResponse;
  now: number;
  /** A reply without `scope` granted what was asked (RFC 6749 §5.1), so this is what the caller asked for. */
  scopeIfUnstated: string;
  /** Names the provider if the login turns out to be gone. */
  provider: string;
}): Promise<{ secret: OAuthSecret; tokens: StoredTokens }> {
  const { previous, issued } = input;
  const next: StoredTokens = {
    refreshToken: issued.refresh_token ?? previous.refreshToken,
    accessToken: issued.access_token,
    expiresAt: input.now + issued.expires_in * 1000,
    scope: issued.scope ?? input.scopeIfUnstated,
  };
  const secret = parseOAuthSecret(
    await input.patch((current) => {
      const latest = parseOAuthSecret(current);
      if (latest.tokens && latest.tokens.accessToken !== previous.accessToken) return current;
      return serializeOAuthSecret({ ...latest, tokens: next });
    }),
  );
  if (!secret.tokens) throw notSignedIn(input.provider);
  return { secret, tokens: secret.tokens };
}

interface BearerOptions {
  /** Builds the error for a refused call. */
  fail(response: Response): Promise<Error>;
  /** Names the provider the owner signs in to again when the token is refused twice. */
  provider: string;
}

/**
 * One call with a bearer token. A 401 means the access token went stale early, so the token is refreshed once
 * (`getToken(true)`) and the call repeated; a second 401 asks the owner to sign in again. With `nullOn404` a missing
 * resource is the answer `null`, not an error. A body the caller will not read is cancelled. A connection that fails or
 * times out is a `NetworkError`.
 */
export async function bearerCall(getToken: (force: boolean) => Promise<string>, url: string | URL, init: RequestInit, options: BearerOptions & { nullOn404: true }): Promise<Response | null>;
export async function bearerCall(getToken: (force: boolean) => Promise<string>, url: string | URL, init: RequestInit, options: BearerOptions & { nullOn404?: false }): Promise<Response>;
export async function bearerCall(getToken: (force: boolean) => Promise<string>, url: string | URL, init: RequestInit, options: BearerOptions & { nullOn404?: boolean }): Promise<Response | null> {
  const send = async (force: boolean) => {
    const authorization = `Bearer ${await getToken(force)}`;
    return fetch(url, { ...init, headers: { ...init.headers, authorization }, signal: timeoutSignal() }).catch((error: unknown) => {
      throw new NetworkError(error, "api");
    });
  };
  let response = await send(false);
  if (response.status === 401) {
    await response.body?.cancel();
    response = await send(true);
    if (response.status === 401) {
      await response.body?.cancel();
      throw notSignedIn(options.provider);
    }
  }
  if (response.status === 404 && options.nullOn404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw await options.fail(response);
  return response;
}

/** What a provider adds to the shared sign-in flow in `integration-login.ts`; everything else there is the same for every provider. */
export interface LoginProvider {
  /** Names the provider in messages: "Google". */
  name: string;
  /** What the tokens' `scope` stands for when the token endpoint's reply omits it. */
  scopeIfUnstated: string;
  /** `config` is the integration row's; an account sign-in has none and passes `{}`. */
  authorizeUrl(input: { config: Record<string, unknown>; redirectUri: string; state: string; challenge: string; loginHint?: string }): string;
  /** Trades the authorization code for tokens. */
  redeem(config: Record<string, unknown>, input: { code: string; redirectUri: string; verifier: string }): Promise<TokenResponse>;
  /** The signed-in account's name, or undefined when the provider does not give one. */
  identify(accessToken: string): Promise<string | undefined>;
  /** Throws when the tokens lack something the sync needs. */
  checkGrant?(issued: TokenResponse): void;
}

/** The sign-in of a provider whose tokens live on each integration row. */
export interface RowLoginProvider extends LoginProvider {
  /** The `config` key that holds the signed-in account. */
  accountKey: "upn" | "email";
}

/** Reads the signed-in account's profile with a fresh access token. */
export async function readProfile<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}`, "user-agent": USER_AGENT }, signal: timeoutSignal() });
  if (!response.ok) throw new Error(`Reading the signed-in account failed (${response.status})`);
  return (await response.json()) as T;
}
