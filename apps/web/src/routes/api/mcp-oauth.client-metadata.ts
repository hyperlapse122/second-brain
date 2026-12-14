import { createFileRoute } from "@tanstack/react-router";

/** The Client ID Metadata Document that remote MCP authorization servers fetch to learn who "Second Brain" is. */
export const Route = createFileRoute("/api/mcp-oauth/client-metadata")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { clientMetadataDocument } = await import("@/server/tools/mcp-oauth");
        return Response.json(clientMetadataDocument(new URL(request.url).origin), { headers: { "cache-control": "public, max-age=3600" } });
      },
    },
  },
});
