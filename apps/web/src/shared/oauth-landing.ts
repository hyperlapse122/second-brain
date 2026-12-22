/** Where a sign-in was started: the account page, or a workspace's integrations page. */
export type LoginSite = { kind: "account" } | { kind: "workspace"; slug: string };

/** Only a fixed code travels in the URL; Microsoft's own wording is kept out of the page and the details land in the integration's lastError. */
export type OAuthOutcome = { oauth: "connected"; integration: string } | { oauth: "denied" | "stale" | "failed" };

/**
 * Where the sign-in callback sends the owner: the page the sign-in was started from, or workspace management when that
 * is not known (a stale or missing `state`).
 */
export function integrationOauthLanding(site: LoginSite | null, outcome: OAuthOutcome): string {
  const path = !site ? "/settings/workspaces" : site.kind === "account" ? "/settings/account" : `/settings/workspace/${encodeURIComponent(site.slug)}/integrations`;
  return `${path}?${new URLSearchParams(outcome)}`;
}
