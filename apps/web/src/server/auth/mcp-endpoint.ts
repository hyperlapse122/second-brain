import { resolveToken, TOKEN_PREFIX } from "../domain/tokens.ts";
import type { McpCaller } from "../mcp/server.ts";
import { callerFromToken, forgetConsent } from "./grants.ts";
import { CORS_HEADERS } from "./cors.ts";
import { MCP_SCOPES, mcpResource, SCOPE_READ } from "./constants.ts";

async function serve(request: Request, caller: McpCaller): Promise<Response> {
  const { handleMcp } = await import("../mcp/server.ts");
  return handleMcp(request, caller);
}

/** The RFC 9728 challenge `requireMcpAuth` sends, for credentials it never sees (personal access tokens). */
function invalidToken(origin: string, description: string): Response {
  const metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: description }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", error_description="${description}", resource_metadata="${metadata}"` } },
  );
}

async function authenticate(request: Request, origin: string): Promise<Response> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (bearer?.startsWith(TOKEN_PREFIX)) {
    const access = await resolveToken(bearer, "mcp");
    return access ? serve(request, { access }) : invalidToken(origin, "Unknown or revoked access token");
  }

  const [{ requireMcpAuth }, { getAuth }] = await Promise.all([import("@better-auth/mcp"), import("./auth.ts")]);
  const handler = requireMcpAuth(
    getAuth(),
    async (req, claims) => {
      const caller = await callerFromToken(claims);
      if (caller) return serve(req, caller);
      if (claims.sub && typeof claims.azp === "string") await forgetConsent(claims.sub, claims.azp);
      return invalidToken(origin, "This connection no longer has access. Connect it again.");
    },
    { resource: mcpResource(origin), requiredScopes: [SCOPE_READ], challengeScopes: MCP_SCOPES },
  );
  return handler(request);
}

export async function handleMcpEndpoint(request: Request, origin: string): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  const response = await authenticate(request, origin);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
