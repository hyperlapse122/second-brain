import { createFileRoute } from "@tanstack/react-router";
import { isSessionValid } from "@/server/lib/session";

/** Only a fixed code travels in the URL; the remote server's own wording is kept out of the page and the details land in the server's lastError. */
type Outcome = { oauth: "connected"; server: string } | { oauth: "denied" | "stale" | "failed" };

const back = (request: Request, outcome: Outcome) =>
  Response.redirect(new URL(`/settings/tools?${new URLSearchParams(outcome)}`, request.url).href, 302);

/** Where a remote MCP server's authorization page sends the owner back after an OAuth login. */
export const Route = createFileRoute("/api/mcp-oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.redirect(new URL("/login", request.url).href, 302);
        const query = new URL(request.url).searchParams;
        const state = query.get("state");
        const code = query.get("code");
        if (query.get("error")) return back(request, { oauth: query.get("error") === "access_denied" ? "denied" : "failed" });
        if (!state || !code) return back(request, { oauth: "failed" });
        const [{ finishMcpLogin }, { ownerAccess }] = await Promise.all([import("@/server/tools/mcp-servers"), import("@/server/domain/access")]);
        try {
          const server = await finishMcpLogin(ownerAccess("web", "mcp-oauth"), { state, code, iss: query.get("iss") ?? undefined });
          return back(request, server ? { oauth: "connected", server: server.name } : { oauth: "stale" });
        } catch {
          return back(request, { oauth: "failed" });
        }
      },
    },
  },
});
