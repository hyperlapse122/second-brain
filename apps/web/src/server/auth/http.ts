import { getAuth, getPasskeyAuth } from "./auth.ts";
import { CORS_HEADERS } from "./cors.ts";
import { AS_METADATA_PATH, AUTH_BASE_PATH } from "./constants.ts";

const PUBLIC_OAUTH_PATHS = new Set([
  `${AUTH_BASE_PATH}/oauth2/token`,
  `${AUTH_BASE_PATH}/oauth2/register`,
  `${AUTH_BASE_PATH}/oauth2/revoke`,
  `${AUTH_BASE_PATH}/oauth2/introspect`,
  `${AUTH_BASE_PATH}/oauth2/userinfo`,
  `${AUTH_BASE_PATH}/jwks`,
]);

const isPublic = (pathname: string) => pathname.startsWith("/.well-known/") || PUBLIC_OAUTH_PATHS.has(pathname);

/**
 * The issuer is `<origin>/api/auth`, so RFC 8414 puts its metadata at
 * `/.well-known/oauth-authorization-server/api/auth`; clients that ignore the issuer path ask for the
 * bare root document, which this rewrites to the same response.
 */
export async function handleAuth(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const publicPath = isPublic(url.pathname);
  if (request.method === "OPTIONS" && publicPath) return new Response(null, { status: 204, headers: CORS_HEADERS });

  if (url.pathname === AS_METADATA_PATH || url.pathname === `${AS_METADATA_PATH}/`) url.pathname = `${AS_METADATA_PATH}${AUTH_BASE_PATH}`;
  const auth = url.pathname.startsWith(`${AUTH_BASE_PATH}/passkey/`) ? await getPasskeyAuth() : getAuth();
  const response = await auth.handler(url.href === request.url ? request : new Request(url, request));
  if (!publicPath) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
