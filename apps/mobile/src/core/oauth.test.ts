import { describe, expect, it } from "vitest";
import { authorizationUrl, codeGrant, needsRefresh, parseCallback, parseMetadata, parseTokens, REDIRECT_URI, refreshGrant } from "./oauth";

const origin = "https://brain.example.com";
const metadata = {
  issuer: `${origin}/api/auth`,
  authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
  token_endpoint: `${origin}/api/auth/oauth2/token`,
  registration_endpoint: `${origin}/api/auth/oauth2/register`,
};

describe("parseMetadata", () => {
  it("accepts endpoints on the server the owner typed", () => {
    expect(parseMetadata(metadata, origin).tokenEndpoint).toBe(metadata.token_endpoint);
  });

  it("refuses an endpoint or issuer elsewhere", () => {
    expect(() => parseMetadata({ ...metadata, token_endpoint: "https://evil.example/token" }, origin)).toThrow();
    expect(() => parseMetadata({ ...metadata, token_endpoint: "https://brain.example.com.evil.example/token" }, origin)).toThrow();
    expect(() => parseMetadata({ ...metadata, issuer: "https://evil.example/api/auth" }, origin)).toThrow();
  });
});

describe("sign-in request and answer", () => {
  it("asks for a code with PKCE for this server's resource", () => {
    const url = new URL(authorizationUrl(parseMetadata(metadata, origin), origin, { clientId: "c1", challenge: "ch", state: "st" }));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "c1",
      redirect_uri: REDIRECT_URI,
      code_challenge: "ch",
      code_challenge_method: "S256",
      resource: `${origin}/mcp`,
      state: "st",
      scope: "memory:read memory:write offline_access",
    });
  });

  it("proves it asked for the code, and asks for tokens for the same resource", () => {
    expect(codeGrant(origin, { clientId: "c1", code: "abc", verifier: "v" })).toMatchObject({ code_verifier: "v", redirect_uri: REDIRECT_URI, resource: `${origin}/mcp` });
    expect(refreshGrant(origin, { clientId: "c1", refreshToken: "r" })).toMatchObject({ refresh_token: "r", resource: `${origin}/mcp` });
  });

  const expected = { state: "st", issuer: `${origin}/api/auth` };

  it("reads the code from the redirect", () => {
    expect(parseCallback(`${REDIRECT_URI}?code=abc&state=st`, expected)).toEqual({ code: "abc" });
  });

  it("refuses another request's answer, another issuer, and a refusal", () => {
    expect(() => parseCallback(`${REDIRECT_URI}?code=abc&state=other`, expected)).toThrow();
    expect(() => parseCallback(`${REDIRECT_URI}?code=abc&state=st&iss=https%3A%2F%2Fevil.example`, expected)).toThrow();
    expect(() => parseCallback(`${REDIRECT_URI}?error=access_denied&state=st`, expected)).toThrow(expect.objectContaining({ code: "access_denied" }));
  });
});

describe("tokens", () => {
  it("keeps the old refresh token when a refresh answers without one", () => {
    expect(parseTokens({ access_token: "a", expires_in: 60 }, 1000, "r0")).toEqual({ accessToken: "a", refreshToken: "r0", expiresAt: 61_000 });
    expect(() => parseTokens({ access_token: "a" }, 1000)).toThrow();
  });

  it("refreshes inside the margin", () => {
    expect(needsRefresh(100_000, 0, 60_000)).toBe(false);
    expect(needsRefresh(60_000, 0, 60_000)).toBe(true);
  });
});
