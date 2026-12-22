import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { jwt } from "better-auth/plugins";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { AUTH_BASE_PATH, CONSENT_PAGE, LOGIN_PAGE, MCP_SCOPES, mcpResource } from "./constants.ts";

const DAY_S = 86_400;

export interface AuthSettings {
  origin: string;
  secret: string;
  devOrigins?: string[];
  database: BetterAuthOptions["database"];
  fetchClientMetadataResource: ClientMetadataResourceFetch;
  hooks?: BetterAuthOptions["hooks"];
}

export function authOptions<const P extends BetterAuthPlugin[]>(s: AuthSettings, extraPlugins: P) {
  return {
    appName: "Second Brain",
    baseURL: s.origin,
    basePath: AUTH_BASE_PATH,
    secret: s.secret,
    trustedOrigins: [s.origin, ...(s.devOrigins ?? [])],
    database: s.database,
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 512,
    },
    session: {
      expiresIn: 30 * DAY_S,
      updateAge: DAY_S,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 15 * 60, max: 10 },
        // It checks the current password, so it gets the same guessing budget as sign-in.
        "/change-password": { window: 15 * 60, max: 10 },
        "/passkey/verify-authentication": { window: 15 * 60, max: 20 },
        "/oauth2/register": { window: 60 * 60, max: 20 },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    hooks: s.hooks,
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: mcpResource(s.origin),
        loginPage: LOGIN_PAGE,
        consentPage: CONSENT_PAGE,
        scopes: MCP_SCOPES,
        grantTypes: ["authorization_code", "refresh_token"],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Native clients (Claude Code, Cursor) register loopback redirects without application_type.
        clientRegistrationDefaultApplicationType: "infer",
        accessTokenExpiresIn: DAY_S,
        refreshTokenExpiresIn: 180 * DAY_S,
        // A phone that lost the answer to a refresh asks again after its 30-second timeout, when the plugin's default
        // window of 30 seconds has closed: that counts as token theft and signs it out.
        refreshTokenReuseInterval: 5 * 60,
      }),
      cimd({ fetchClientMetadataResource: s.fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
      ...extraPlugins,
    ],
  } satisfies BetterAuthOptions;
}
