import { ApiError } from "./api-error";

export const REDIRECT_URI = "dev.h82.secondbrain:/oauth";
export const SCOPE = "memory:read memory:write offline_access";

export const metadataUrl = (origin: string) => `${origin}/.well-known/oauth-authorization-server`;
export const revocationUrl = (origin: string) => `${origin}/api/auth/oauth2/revoke`;
export const resourceOf = (origin: string) => `${origin}/mcp`;

export interface ServerMetadata {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
}

const invalid = (message: string) => new ApiError({ status: 200, code: "invalid_server", message });

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

/** The endpoints must live on the server the owner typed, so a metadata document cannot send the code elsewhere. */
export function parseMetadata(body: unknown, origin: string): ServerMetadata {
  const doc = asRecord(body);
  const endpoint = (key: string) => {
    const value = doc[key];
    if (typeof value !== "string" || !value.startsWith(`${origin}/`)) throw invalid(`Sign-in metadata has no usable ${key}`);
    return value;
  };
  if (doc["issuer"] !== `${origin}/api/auth`) throw invalid("Sign-in metadata names another issuer");
  return {
    issuer: `${origin}/api/auth`,
    authorizationEndpoint: endpoint("authorization_endpoint"),
    tokenEndpoint: endpoint("token_endpoint"),
    registrationEndpoint: endpoint("registration_endpoint"),
  };
}

export const registrationRequest = (clientName: string) => ({
  client_name: clientName,
  redirect_uris: [REDIRECT_URI],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  application_type: "native",
  scope: SCOPE,
});

export function authorizationUrl(metadata: ServerMetadata, origin: string, p: { clientId: string; challenge: string; state: string }): string {
  const url = new URL(metadata.authorizationEndpoint);
  const query = {
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    resource: resourceOf(origin),
  };
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

/** Reads the redirect the browser session returned. The URL has no authority, so only its query is parsed. */
export function parseCallback(callbackUrl: string, expected: { state: string; issuer: string }): { code: string } {
  const at = callbackUrl.indexOf("?");
  const query = new URLSearchParams(at === -1 ? "" : callbackUrl.slice(at + 1).split("#")[0]);
  if (query.get("state") !== expected.state) throw invalid("Sign-in answer does not match the request");
  const issuer = query.get("iss");
  if (issuer !== null && issuer !== expected.issuer) throw invalid("Sign-in answer came from another issuer");
  const error = query.get("error");
  if (error) throw new ApiError({ status: 400, code: error, message: query.get("error_description") ?? error });
  const code = query.get("code");
  if (!code) throw invalid("Sign-in answer has no code");
  return { code };
}

export const codeGrant = (origin: string, p: { clientId: string; code: string; verifier: string }) => ({
  grant_type: "authorization_code",
  client_id: p.clientId,
  code: p.code,
  code_verifier: p.verifier,
  redirect_uri: REDIRECT_URI,
  resource: resourceOf(origin),
});

export const refreshGrant = (origin: string, p: { clientId: string; refreshToken: string }) => ({
  grant_type: "refresh_token",
  client_id: p.clientId,
  refresh_token: p.refreshToken,
  resource: resourceOf(origin),
});

/** A refresh may answer without a new refresh token; the old one then stays valid. */
export function parseTokens(body: unknown, now: number, previousRefreshToken?: string): Tokens {
  const doc = asRecord(body);
  const accessToken = doc["access_token"];
  const refreshToken = typeof doc["refresh_token"] === "string" ? doc["refresh_token"] : previousRefreshToken;
  const lifetime = typeof doc["expires_in"] === "number" ? doc["expires_in"] : 3600;
  if (typeof accessToken !== "string" || !refreshToken) throw invalid("Token answer is incomplete");
  return { accessToken, refreshToken, expiresAt: now + lifetime * 1000 };
}

export const needsRefresh = (expiresAt: number, now: number, marginMs: number): boolean => expiresAt - now <= marginMs;
