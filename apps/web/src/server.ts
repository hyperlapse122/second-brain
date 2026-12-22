import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { isAuthPath } from "./server/auth/constants.ts";

// A Durable Object class must be exported from the entry module for the platform to find it.
export { MipDecryptor } from "./server/integrations/mail/mip-decryptor.ts";
// The container's egress filter: MipDecryptor routes the container's outbound requests through it.
export { ContainerProxy } from "@cloudflare/containers";
export { ThinkAgentEntrypoint } from "./server/think-agent.ts";

const start = createServerEntry({ fetch: (request, opts) => handler.fetch(request, opts) });

// Scripts are not restricted here, because TanStack Start hydrates through inline scripts.
const CONTENT_SECURITY_POLICY = "img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

function withCsp(response: Response): Response {
  if (!response.headers.get("content-type")?.includes("text/html")) return response;
  const secured = new Response(response.body, response);
  secured.headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  return secured;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      const { handleMcpEndpoint } = await import("./server/auth/mcp-endpoint.ts");
      return handleMcpEndpoint(request, env.APP_ORIGIN);
    }
    if (isAuthPath(pathname)) {
      const { handleAuth } = await import("./server/auth/http.ts");
      return handleAuth(request);
    }
    if (pathname.startsWith("/api/v1/")) {
      const { handleRest } = await import("./server/rest/handler.ts");
      return handleRest(request);
    }
    return withCsp(await start.fetch(request));
  },

  async scheduled(controller, _env, ctx) {
    const { runScheduled } = await import("./server/jobs/scheduled.ts");
    ctx.waitUntil(runScheduled(controller.cron, controller.scheduledTime));
  },

  // Awaited, not waitUntil: `setReject` only takes effect while the handler is still running.
  async email(message) {
    const { receiveEmail } = await import("./server/integrations/inbound-email.ts");
    await receiveEmail(message);
  },
} satisfies ExportedHandler<Env>;
