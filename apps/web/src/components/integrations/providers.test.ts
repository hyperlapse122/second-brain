import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDERS, needsSignin } from "../../shared/enums.ts";
import { credentialPayload, EMPTY_CREDENTIALS, PROVIDERS } from "./providers.ts";

const values = { secret: "s3cret", host: "imap.example.com", username: "me@example.com", tenantId: "contoso", clientId: "app-id", sources: [{ kind: "folder" as const, id: "1aBcDeFgHiJkLm" }] };

describe("provider registry", () => {
  it("describes every provider the server accepts", () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual([...INTEGRATION_PROVIDERS].sort());
  });

  it("signs in through OAuth exactly for the providers the server treats as needing a sign-in", () => {
    for (const provider of INTEGRATION_PROVIDERS) {
      expect(["m365", "google"].includes(PROVIDERS[provider].credential.kind)).toBe(needsSignin(provider));
    }
  });
});

describe("credentialPayload", () => {
  it("sends only the secret for a token or url source", () => {
    expect(credentialPayload(PROVIDERS.notion.credential, values)).toEqual({ secret: "s3cret", config: {} });
  });

  it("sends the app password with host and account for IMAP", () => {
    expect(credentialPayload(PROVIDERS.imap.credential, values)).toEqual({ secret: "s3cret", config: { host: "imap.example.com", username: "me@example.com" } });
  });

  it("sends no secret for Microsoft sign-in, even if one was typed before switching provider", () => {
    expect(credentialPayload(PROVIDERS.m365.credential, values)).toEqual({ secret: "", config: { tenantId: "contoso", clientId: "app-id" } });
  });

  it("sends the chosen Drive selectors and no secret for Google", () => {
    expect(credentialPayload(PROVIDERS.google.credential, values)).toEqual({ secret: "", config: { sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] } });
  });

  it("starts Google on files shared with the owner", () => {
    expect(EMPTY_CREDENTIALS.sources).toEqual([{ kind: "shared" }]);
  });

  it("starts IMAP on Gmail's server", () => {
    expect(EMPTY_CREDENTIALS.host).toBe("imap.gmail.com");
  });
});
