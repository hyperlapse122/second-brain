import { buildAuthorizeUrl, codeRedemption, M365_NAME, M365_SCOPES, m365ConfigSchema, requestToken } from "./m365-auth.ts";
import { GRAPH } from "./m365-graph.ts";
import { readProfile, type RowLoginProvider } from "./oauth.ts";

/** What a Microsoft sign-in adds to the shared flow: the Entra authorize URL, a code redeemed without a client secret (the PKCE verifier proves the request), and the UPN from `/me`. */
export const m365Login: RowLoginProvider = {
  name: M365_NAME,
  accountKey: "upn",
  scopeIfUnstated: M365_SCOPES.redeem,
  authorizeUrl: ({ config: raw, redirectUri, state, challenge, loginHint }) => {
    const config = m365ConfigSchema.parse(raw);
    return buildAuthorizeUrl({ tenantId: config.tenantId, clientId: config.clientId, redirectUri, state, challenge, scope: M365_SCOPES.login, ...(loginHint ? { loginHint } : {}) });
  },
  redeem: (config, input) => requestToken(m365ConfigSchema.parse(config), codeRedemption({ ...input, scope: M365_SCOPES.redeem })),
  async identify(accessToken) {
    const profile = await readProfile<{ userPrincipalName?: string; mail?: string }>(`${GRAPH}/me?$select=userPrincipalName,mail`, accessToken);
    return profile.userPrincipalName ?? profile.mail;
  },
};
