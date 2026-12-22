import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Access } from "../domain/access.ts";
import { registerTools, TOOL_INSTRUCTIONS } from "./tools.ts";

export interface McpCaller {
  access: Access;
}

export function handleMcp(request: Request, { access }: McpCaller): Promise<Response> {
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "second-brain", version: "1.0.0" }, { instructions: TOOL_INSTRUCTIONS });
      registerTools(server, access);
      return server;
    },
    { onerror: (error) => console.error("mcp", error) },
  );
  return handler.fetch(request);
}
