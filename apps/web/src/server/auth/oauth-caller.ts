import { requireMcpAuth } from "@better-auth/mcp";
import type { Channel } from "../domain/access.ts";
import type { McpCaller } from "../mcp/server.ts";
import { getAuth } from "./auth.ts";
import { MCP_SCOPES, mcpResource, SCOPE_READ } from "./constants.ts";
import { callerFromToken, forgetConsent } from "./grants.ts";

/** `caller` is null when the grant behind a valid token was revoked. `challenge` is the verifier's own refusal. */
export type OAuthCheck = { caller: McpCaller | null } | { challenge: Response };

/** Checks an OAuth access token issued for `<origin>/mcp`, the one resource every client of the app signs in to. */
export async function checkOAuthToken(request: Request, origin: string, channel: Channel): Promise<OAuthCheck> {
  let verified: OAuthCheck | undefined;
  const handler = requireMcpAuth(
    getAuth(),
    async (_req, claims) => {
      const caller = await callerFromToken(claims, channel);
      if (!caller && claims.sub && typeof claims.azp === "string") await forgetConsent(claims.sub, claims.azp);
      verified = { caller };
      return new Response(null);
    },
    { resource: mcpResource(origin), requiredScopes: [SCOPE_READ], challengeScopes: MCP_SCOPES },
  );
  const response = await handler(request);
  return verified ?? { challenge: response };
}
