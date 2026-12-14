import { createFileRoute } from "@tanstack/react-router";
import { isSessionValid } from "@/server/lib/session";

/** Only a fixed code travels in the URL; Microsoft's own wording is kept out of the page and the details land in the integration's lastError. */
type Outcome = { oauth: "connected"; integration: string } | { oauth: "denied" | "stale" | "failed" };

const back = (request: Request, outcome: Outcome) =>
  Response.redirect(new URL(`/settings/integrations?${new URLSearchParams(outcome)}`, request.url).href, 302);

/** Where Microsoft sends the owner back after the Microsoft 365 sign-in. The path is registered on the Entra app. */
export const Route = createFileRoute("/api/integration-oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.redirect(new URL("/login", request.url).href, 302);
        const query = new URL(request.url).searchParams;
        const state = query.get("state");
        const code = query.get("code");
        if (query.get("error")) return back(request, { oauth: query.get("error") === "access_denied" ? "denied" : "failed" });
        if (!state || !code) return back(request, { oauth: "failed" });
        const [{ finishM365Login }, { ownerAccess }] = await Promise.all([import("@/server/integrations/m365-login"), import("@/server/domain/access")]);
        try {
          const done = await finishM365Login(ownerAccess("web", "integration-oauth"), { state, code });
          return back(request, done ? { oauth: "connected", integration: done.name } : { oauth: "stale" });
        } catch {
          return back(request, { oauth: "failed" });
        }
      },
    },
  },
});
