import { env } from "cloudflare:workers";
import type {
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.ts";
import { mcpServers, type McpServer } from "../db/schema.ts";
import { decryptString, encryptString, randomToken } from "../lib/crypto.ts";

export const OAUTH_CALLBACK_PATH = "/api/mcp-oauth/callback";
export const CLIENT_METADATA_PATH = "/api/mcp-oauth/client-metadata";

/**
 * The Client ID Metadata Document (CIMD) this dashboard origin publishes. An authorization server that advertises
 * `client_id_metadata_document_supported` takes its URL as the client_id and fetches this instead of asking for
 * dynamic client registration, so the brain needs no registration per server. The document must name its own URL.
 */
export function clientMetadataDocument(origin: string): OAuthClientMetadata & { client_id: string } {
  return {
    ...CLIENT,
    client_id: new URL(CLIENT_METADATA_PATH, origin).href,
    client_uri: new URL("/", origin).href,
    redirect_uris: [new URL(OAUTH_CALLBACK_PATH, origin).href],
  };
}

/** What the brain says about itself both in the CIMD and in a DCR request. A public client: PKCE, no secret. */
const CLIENT = {
  client_name: "Second Brain",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
} satisfies Partial<OAuthClientMetadata>;

/** Everything an OAuth MCP server needs between requests. Stored encrypted in `mcp_servers.oauth_enc`. */
export interface OAuthState {
  redirectUrl?: string;
  scope?: string;
  clientInformation?: StoredOAuthClientInformation;
  tokens?: StoredOAuthTokens;
  codeVerifier?: string;
  discovery?: OAuthDiscoveryState;
}

export async function readOAuthState(row: Pick<McpServer, "oauthEnc">): Promise<OAuthState> {
  return row.oauthEnc ? (JSON.parse(await decryptString(env.ENCRYPTION_KEY, row.oauthEnc)) as OAuthState) : {};
}

const sameTokens = (a: StoredOAuthTokens | undefined, b: StoredOAuthTokens | undefined) =>
  a?.access_token === b?.access_token && a?.refresh_token === b?.refresh_token;

/**
 * Persists the SDK's OAuth state for one server. `interactive` is true only while the owner is starting a login
 * in the dashboard; elsewhere (ingest, Ask) an expired login cannot send anyone to a browser, so it fails instead.
 *
 * Ingest and Ask can refresh the same server at once. Every write therefore patches the stored state with a
 * compare-and-swap instead of writing this run's copy, so one run never erases tokens another run just saved.
 */
export class StoredOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | null = null;

  constructor(
    private readonly serverId: string,
    private data: OAuthState,
    private readonly interactive: boolean,
  ) {}

  get redirectUrl(): string | undefined {
    return this.data.redirectUrl;
  }

  get scope(): string | undefined {
    return this.data.scope;
  }

  /** Offered only on https: an authorization server cannot fetch a document from a local http dev origin, so those use DCR. */
  get clientMetadataUrl(): string | undefined {
    const origin = this.data.redirectUrl && new URL(this.data.redirectUrl);
    return origin && origin.protocol === "https:" ? clientMetadataDocument(origin.origin).client_id : undefined;
  }

  /** Sent for dynamic client registration (DCR) when the authorization server does not take CIMD. */
  get clientMetadata(): OAuthClientMetadata {
    return {
      ...CLIENT,
      redirect_uris: this.data.redirectUrl ? [this.data.redirectUrl] : [],
      ...(this.data.scope ? { scope: this.data.scope } : {}),
    };
  }

  /** Points the login at this dashboard origin. A client registered for another redirect URI cannot be reused. */
  prepareLogin(redirectUrl: string, scope: string | undefined): Promise<void> {
    return this.patch((stored) => {
      const next: OAuthState = { ...stored, redirectUrl, scope: scope ?? stored.scope };
      if (stored.redirectUrl !== redirectUrl) delete next.clientInformation;
      return next;
    });
  }

  async state(): Promise<string> {
    // The SDK asks for `state` before it writes a PKCE verifier, so failing here keeps an unattended run from
    // clobbering a login the owner has in progress.
    if (!this.interactive) {
      throw new Error(
        this.data.tokens
          ? "Could not refresh the OAuth login; the next run retries, and if this keeps failing, sign in again under Settings → 도구"
          : "The OAuth login expired; sign in again under Settings → 도구",
      );
    }
    const value = randomToken();
    await db().update(mcpServers).set({ oauthState: value }).where(eq(mcpServers.id, this.serverId));
    return value;
  }

  clientInformation() {
    return this.data.clientInformation;
  }

  saveClientInformation(info: StoredOAuthClientInformation) {
    return this.patch((stored) => ({ ...stored, clientInformation: info }));
  }

  tokens() {
    return this.data.tokens;
  }

  saveTokens(tokens: StoredOAuthTokens) {
    return this.patch((stored) => ({ ...stored, tokens }));
  }

  redirectToAuthorization(url: URL): void {
    if (!this.interactive) throw new Error("The OAuth login expired; sign in again under Settings → 도구");
    this.authorizationUrl = url;
  }

  saveCodeVerifier(codeVerifier: string) {
    return this.patch((stored) => ({ ...stored, codeVerifier }));
  }

  codeVerifier(): string {
    if (!this.data.codeVerifier) throw new Error("No OAuth login is in progress for this server");
    return this.data.codeVerifier;
  }

  saveDiscoveryState(discovery: OAuthDiscoveryState) {
    return this.patch((stored) => ({ ...stored, discovery }));
  }

  discoveryState() {
    return this.data.discovery;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    const drop: Record<typeof scope, Array<keyof OAuthState>> = {
      all: ["clientInformation", "tokens", "codeVerifier", "discovery"],
      client: ["clientInformation"],
      tokens: ["tokens"],
      verifier: ["codeVerifier"],
      discovery: ["discovery"],
    };
    const usedTokens = this.data.tokens;
    return this.patch((stored) => {
      const next = { ...stored };
      for (const key of drop[scope]) {
        // Tokens that changed since this run read them belong to a run whose refresh won; keep them.
        if (key === "tokens" && !sameTokens(stored.tokens, usedTokens)) continue;
        delete next[key];
      }
      return next;
    });
  }

  private async patch(change: (stored: OAuthState) => OAuthState): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await db().select({ oauthEnc: mcpServers.oauthEnc }).from(mcpServers).where(eq(mcpServers.id, this.serverId)).get();
      if (!row) throw new Error("This MCP server was deleted");
      const next = change(await readOAuthState(row));
      const oauthEnc = await encryptString(env.ENCRYPTION_KEY, JSON.stringify(next));
      const unchanged = row.oauthEnc === null ? isNull(mcpServers.oauthEnc) : eq(mcpServers.oauthEnc, row.oauthEnc);
      const written = await db()
        .update(mcpServers)
        .set({ oauthEnc })
        .where(and(eq(mcpServers.id, this.serverId), unchanged))
        .returning({ id: mcpServers.id })
        .get();
      if (written) {
        this.data = next;
        return;
      }
    }
    throw new Error("Another run kept changing this MCP server's login; try again");
  }
}
