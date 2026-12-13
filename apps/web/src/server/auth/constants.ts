export const SCOPE_READ = "memory:read";
export const SCOPE_WRITE = "memory:write";
/** Without it the provider issues no refresh token, and an agent would have to sign in again every day. */
export const SCOPE_OFFLINE = "offline_access";
export const MCP_SCOPES = [SCOPE_READ, SCOPE_WRITE, SCOPE_OFFLINE];

export const AUTH_BASE_PATH = "/api/auth";
export const LOGIN_PAGE = "/login";
export const CONSENT_PAGE = "/consent";
export const AS_METADATA_PATH = "/.well-known/oauth-authorization-server";
export const PR_METADATA_PATH = "/.well-known/oauth-protected-resource";

export const mcpResource = (origin: string) => `${origin}/mcp`;

export function isAuthPath(pathname: string): boolean {
  return (
    pathname === AUTH_BASE_PATH ||
    pathname.startsWith(`${AUTH_BASE_PATH}/`) ||
    pathname.startsWith(AS_METADATA_PATH) ||
    pathname.startsWith(PR_METADATA_PATH)
  );
}
