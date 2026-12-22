import { createFileRoute } from "@tanstack/react-router";
import { integrationOauthLanding, type LoginSite, type OAuthOutcome } from "@/shared/oauth-landing";
import { isSessionValid } from "@/server/lib/session";

const back = (request: Request, site: LoginSite | null, outcome: OAuthOutcome) =>
  Response.redirect(new URL(integrationOauthLanding(site, outcome), request.url).href, 302);

/** Where an OAuth provider sends the owner back after an integration or account sign-in (Microsoft 365, Google, GitHub). The path is registered on each provider's app. */
export const Route = createFileRoute("/api/integration-oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.redirect(new URL("/login", request.url).href, 302);
        const query = new URL(request.url).searchParams;
        const state = query.get("state");
        const code = query.get("code");
        const [{ finishLogin, loginSiteForOAuthState }, { ownerAccess }] = await Promise.all([import("@/server/integrations/integration-login"), import("@/server/domain/access")]);
        const access = ownerAccess("web", "integration-oauth");
        // Read before finishLogin claims the state, so every failure below can still land where the sign-in started.
        const site = state ? await loginSiteForOAuthState(access, state).catch(() => null) : null;
        if (query.get("error")) return back(request, site, { oauth: query.get("error") === "access_denied" ? "denied" : "failed" });
        if (!state || !code) return back(request, site, { oauth: "failed" });
        try {
          const done = await finishLogin(access, { state, code });
          return back(request, site, done ? { oauth: "connected", integration: done.name } : { oauth: "stale" });
        } catch {
          return back(request, site, { oauth: "failed" });
        }
      },
    },
  },
});
