import { createFileRoute } from "@tanstack/react-router";
import { integrationOauthLanding, type OAuthOutcome } from "@/shared/oauth-landing";
import { isSessionValid } from "@/server/lib/session";

const back = (request: Request, workspaceSlug: string | null, outcome: OAuthOutcome) =>
  Response.redirect(new URL(integrationOauthLanding(workspaceSlug, outcome), request.url).href, 302);

/** Where Microsoft sends the owner back after the Microsoft 365 sign-in. The path is registered on the Entra app. */
export const Route = createFileRoute("/api/integration-oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.redirect(new URL("/login", request.url).href, 302);
        const query = new URL(request.url).searchParams;
        const state = query.get("state");
        const code = query.get("code");
        const [{ finishM365Login, workspaceSlugForOAuthState }, { ownerAccess }] = await Promise.all([import("@/server/integrations/m365-login"), import("@/server/domain/access")]);
        const access = ownerAccess("web", "integration-oauth");
        // Read before finishM365Login claims the state, so every failure below can still land on its own workspace.
        const workspaceSlug = state ? await workspaceSlugForOAuthState(access, state) : null;
        if (query.get("error")) return back(request, workspaceSlug, { oauth: query.get("error") === "access_denied" ? "denied" : "failed" });
        if (!state || !code) return back(request, workspaceSlug, { oauth: "failed" });
        try {
          const done = await finishM365Login(access, { state, code });
          return done ? back(request, done.workspaceSlug, { oauth: "connected", integration: done.name }) : back(request, null, { oauth: "stale" });
        } catch {
          return back(request, workspaceSlug, { oauth: "failed" });
        }
      },
    },
  },
});
