import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDERS, needsSignin, SIGNIN_PROVIDERS } from "../../shared/enums.ts";
import { credentialPayload, emptyCredentials, NO_CREDENTIALS, PROVIDERS } from "./providers.ts";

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
    expect(credentialPayload({ kind: "secret", spec: { kind: "secret", label: "", hint: "" }, secret: "s3cret" })).toEqual({ secret: "s3cret", config: {} });
  });

  it("sends the app password with host and account for IMAP", () => {
    expect(credentialPayload({ kind: "imap", secret: "s3cret", host: "imap.example.com", username: "me@example.com" })).toEqual({
      secret: "s3cret",
      config: { host: "imap.example.com", username: "me@example.com" },
    });
  });

  it("sends no secret for Microsoft sign-in", () => {
    expect(credentialPayload({ kind: "m365", reads: "", tenantId: "contoso", clientId: "app-id" })).toEqual({ secret: "", config: { tenantId: "contoso", clientId: "app-id" } });
  });

  it("sends the chosen Drive selectors and no secret for Google", () => {
    expect(credentialPayload({ kind: "google", sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] })).toEqual({ secret: "", config: { sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] } });
  });

  it("sends the chosen scope and no secret for GitHub", () => {
    expect(credentialPayload({ kind: "github", scope: { involvement: "all", repos: ["octo"] } })).toEqual({ secret: "", config: { scope: { involvement: "all", repos: ["octo"] } } });
  });
});

describe("emptyCredentials", () => {
  it("has the values of the credential kind each provider uses", () => {
    for (const provider of INTEGRATION_PROVIDERS) expect(emptyCredentials(PROVIDERS[provider].credential).kind).toBe(PROVIDERS[provider].credential.kind);
  });

  it("carries nothing typed for another provider: switching to a source resets the form to its blank", () => {
    for (const provider of INTEGRATION_PROVIDERS) {
      const blank = emptyCredentials(PROVIDERS[provider].credential);
      expect(credentialPayload(blank).secret).toBe("");
      expect(blank).not.toBe(NO_CREDENTIALS);
    }
    expect(credentialPayload(NO_CREDENTIALS)).toEqual({ secret: "", config: {} });
  });

  it("keeps the copy a secret source needs, and what a Microsoft sign-in reads", () => {
    expect(emptyCredentials(PROVIDERS.ical.credential)).toMatchObject({ kind: "secret", spec: { label: "비공개 iCal 주소" } });
    expect(emptyCredentials(PROVIDERS.m365.credential)).toMatchObject({ kind: "m365", reads: expect.stringContaining("Mail.Read") });
  });

  it("starts Google on files shared with the owner", () => {
    expect(emptyCredentials(PROVIDERS.google.credential)).toEqual({ kind: "google", sources: [{ kind: "shared" }] });
  });

  it("starts IMAP on Gmail's server", () => {
    expect(emptyCredentials(PROVIDERS.imap.credential)).toMatchObject({ kind: "imap", host: "imap.gmail.com" });
  });
});
