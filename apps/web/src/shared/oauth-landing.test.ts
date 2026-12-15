import { describe, expect, it } from "vitest";
import { integrationOauthLanding } from "./oauth-landing.ts";

describe("integrationOauthLanding", () => {
  it("lands on the integrations page of the integration's workspace", () => {
    expect(integrationOauthLanding("client-a", { oauth: "connected", integration: "회사 메일" })).toBe(
      `/settings/workspace/client-a/integrations?oauth=connected&integration=${encodeURIComponent("회사 메일").replace(/%20/g, "+")}`,
    );
    expect(integrationOauthLanding("client-a", { oauth: "denied" })).toBe("/settings/workspace/client-a/integrations?oauth=denied");
  });

  it("falls back to workspace management, keeping the outcome, when no workspace is known", () => {
    expect(integrationOauthLanding(null, { oauth: "stale" })).toBe("/settings/workspaces?oauth=stale");
  });

  it("escapes the slug so it stays one path segment", () => {
    expect(integrationOauthLanding("a/b?c", { oauth: "failed" })).toBe("/settings/workspace/a%2Fb%3Fc/integrations?oauth=failed");
  });
});
