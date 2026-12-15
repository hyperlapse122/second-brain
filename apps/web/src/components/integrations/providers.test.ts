import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDERS, isM365Provider } from "../../shared/enums.ts";
import { credentialPayload, EMPTY_CREDENTIALS, PROVIDERS } from "./providers.ts";

const values = { secret: "s3cret", host: "imap.example.com", username: "me@example.com", tenantId: "contoso", clientId: "app-id" };

describe("provider registry", () => {
  it("describes every provider the server accepts", () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual([...INTEGRATION_PROVIDERS].sort());
  });

  it("signs in through Microsoft exactly for the providers the server treats as M365", () => {
    for (const provider of INTEGRATION_PROVIDERS) {
      expect(PROVIDERS[provider].credential.kind === "m365").toBe(isM365Provider(provider));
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
    expect(credentialPayload(PROVIDERS.teams.credential, values)).toEqual({ secret: "", config: { tenantId: "contoso", clientId: "app-id" } });
  });

  it("starts IMAP on Gmail's server", () => {
    expect(EMPTY_CREDENTIALS.host).toBe("imap.gmail.com");
  });
});
