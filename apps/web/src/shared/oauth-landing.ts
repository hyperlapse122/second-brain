/** Only a fixed code travels in the URL; Microsoft's own wording is kept out of the page and the details land in the integration's lastError. */
export type OAuthOutcome = { oauth: "connected"; integration: string } | { oauth: "denied" | "stale" | "failed" };

/**
 * Where the Microsoft 365 sign-in callback sends the owner: the integrations page of the workspace the sign-in
 * belongs to, or workspace management when no workspace is known (a stale or missing `state`).
 */
export function integrationOauthLanding(workspaceSlug: string | null, outcome: OAuthOutcome): string {
  const path = workspaceSlug ? `/settings/workspace/${encodeURIComponent(workspaceSlug)}/integrations` : "/settings/workspaces";
  return `${path}?${new URLSearchParams(outcome)}`;
}
