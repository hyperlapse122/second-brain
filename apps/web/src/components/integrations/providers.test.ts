import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDERS, needsSignin, SIGNIN_PROVIDERS } from "../../shared/enums.ts";
import { credentialPayload, emptyCredentials, PROVIDERS, type CredentialValues } from "./providers.ts";

describe("provider registry", () => {
  it("describes every provider the server accepts", () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual([...INTEGRATION_PROVIDERS].sort());
  });

  it("signs in through OAuth exactly for the providers the server treats as needing a sign-in", () => {
    const signInKinds: readonly string[] = SIGNIN_PROVIDERS;
    expect(INTEGRATION_PROVIDERS.filter((provider) => signInKinds.includes(PROVIDERS[provider].credential.kind))).toEqual([...SIGNIN_PROVIDERS]);
    for (const provider of SIGNIN_PROVIDERS) expect(needsSignin(provider)).toBe(true);
  });
});

describe("credentialPayload", () => {
  it("sends only the secret for a token or url source", () => {
    expect(credentialPayload({ kind: "secret", secret: "s3cret" })).toEqual({ secret: "s3cret", config: {} });
  });

  it("sends the app password with host and account for IMAP", () => {
    expect(credentialPayload({ kind: "imap", secret: "s3cret", host: "imap.example.com", username: "me@example.com" })).toEqual({
      secret: "s3cret",
      config: { host: "imap.example.com", username: "me@example.com" },
    });
  });

  it("sends no secret for Microsoft sign-in", () => {
    expect(credentialPayload({ kind: "m365", tenantId: "contoso", clientId: "app-id" })).toEqual({ secret: "", config: { tenantId: "contoso", clientId: "app-id" } });
  });

  it("sends the chosen Drive selectors and no secret for Google", () => {
    expect(credentialPayload({ kind: "google", sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] })).toEqual({ secret: "", config: { sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] } });
  });
});

describe("emptyCredentials", () => {
  it("has the values of the credential kind each provider uses", () => {
    for (const provider of INTEGRATION_PROVIDERS) expect(emptyCredentials(PROVIDERS[provider].credential).kind).toBe(PROVIDERS[provider].credential.kind);
  });

  it("starts Google on files shared with the owner", () => {
    expect(emptyCredentials(PROVIDERS.google.credential)).toEqual({ kind: "google", sources: [{ kind: "shared" }] });
  });

  it("starts IMAP on Gmail's server", () => {
    const values: CredentialValues = emptyCredentials(PROVIDERS.imap.credential);
    expect(values).toMatchObject({ kind: "imap", host: "imap.gmail.com" });
  });
});
