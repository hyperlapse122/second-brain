import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {} }));

import { buildGoogleAuthorizeUrl, googleClient, GoogleTokens } from "./google-auth.ts";
import { parseOAuthSecret, serializeOAuthSecret, SigninRequiredError, type OAuthSecret } from "./oauth.ts";

const client = { clientId: "cid.apps.googleusercontent.com", clientSecret: "csecret" };
const NOW = Date.parse("2026-12-02T00:00:00Z");

afterEach(() => vi.unstubAllGlobals());

describe("the authorize URL", () => {
  const url = new URL(buildGoogleAuthorizeUrl({ clientId: client.clientId, redirectUri: "https://brain.example/api/integration-oauth/callback", state: "st", challenge: "ch" }));

  it("asks for a refresh token on every login", () => {
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("proves the redeeming request with PKCE and asks only for Drive read access", () => {
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe("ch");
    expect(url.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/drive.readonly");
  });
});

describe("the client secrets", () => {
  it("names the missing Worker secrets", () => {
    expect(() => googleClient({ GOOGLE_CLIENT_ID: "x" })).toThrow(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/);
  });
});

function tokens(secret: OAuthSecret, patch = async (change: (c: string) => string | Promise<string>) => change(serializeOAuthSecret(secret))) {
  return new GoogleTokens({ client, secret, patch, now: () => NOW });
}

const stale: OAuthSecret = { tokens: { refreshToken: "r1", accessToken: "old", expiresAt: NOW - 1000, scope: "x" } };

describe("GoogleTokens", () => {
  it("refreshes a stale access token with the client secret and keeps the refresh token", async () => {
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({ access_token: "new", expires_in: 3600, scope: "drive" }));
    vi.stubGlobal("fetch", fetchMock);
    let stored = serializeOAuthSecret(stale);
    const t = tokens(stale, async (change) => (stored = await change(stored)));

    expect(await t.access()).toBe("new");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://oauth2.googleapis.com/token");
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe("POST");
    const body = new URLSearchParams(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(Object.fromEntries(body)).toEqual({ client_id: client.clientId, client_secret: client.clientSecret, grant_type: "refresh_token", refresh_token: "r1" });
    expect(parseOAuthSecret(stored).tokens).toMatchObject({ refreshToken: "r1", accessToken: "new", expiresAt: NOW + 3_600_000 });
  });

  it("turns invalid_grant into a request to sign in again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 })));
    await expect(tokens(stale).access()).rejects.toBeInstanceOf(SigninRequiredError);
  });

  it("needs a sign-in, naming Google, when there are no tokens at all", async () => {
    await expect(tokens({}).access()).rejects.toBeInstanceOf(SigninRequiredError);
    await expect(tokens({}).access()).rejects.toThrow(/Google/);
  });
});
