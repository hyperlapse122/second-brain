import { describe, expect, it } from "vitest";
import { integrationOauthLanding } from "./oauth-landing.ts";

describe("integrationOauthLanding", () => {
  it("lands on the integrations page of the integration's workspace", () => {
    expect(integrationOauthLanding({ kind: "workspace", slug: "client-a" }, { oauth: "connected", integration: "회사 메일" })).toBe(
      `/settings/workspace/client-a/integrations?oauth=connected&integration=${encodeURIComponent("회사 메일").replace(/%20/g, "+")}`,
    );
    expect(integrationOauthLanding({ kind: "workspace", slug: "client-a" }, { oauth: "denied" })).toBe("/settings/workspace/client-a/integrations?oauth=denied");
  });

  it("lands an account sign-in on the account page with the same outcome", () => {
    expect(integrationOauthLanding({ kind: "account" }, { oauth: "connected", integration: "GitHub" })).toBe("/settings/account?oauth=connected&integration=GitHub");
  });

  it("falls back to workspace management, keeping the outcome, when no workspace is known", () => {
    expect(integrationOauthLanding(null, { oauth: "stale" })).toBe("/settings/workspaces?oauth=stale");
  });

  it("escapes the slug so it stays one path segment", () => {
    expect(integrationOauthLanding({ kind: "workspace", slug: "a/b?c" }, { oauth: "failed" })).toBe("/settings/workspace/a%2Fb%3Fc/integrations?oauth=failed");
  });
});
