import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Access } from "../domain/access.ts";
import { registerTools } from "./tools.ts";

const INSTRUCTIONS = `This is the user's second brain: durable memory shared by every AI agent they use.
- At the start of a session or task, call recall (and brief for planning work) to load relevant context about the user, their projects, and their preferences.
- Before answering questions about the user's past decisions, preferences, people, or plans, call recall first.
- When a durable fact, decision, preference, or task appears, call remember. Do not store chit-chat or things already stored.
- Memories live in workspaces, which are hard scopes (for example Personal or one client). Use list_workspaces to see which ones you may use, and never mix workspaces.
- Notes without a container wait in the workspace Inbox. Use list_containers to file them under projects, areas, or resources.`;

export interface McpCaller {
  access: Access;
}

export function handleMcp(request: Request, { access }: McpCaller): Promise<Response> {
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "second-brain", version: "1.0.0" }, { instructions: INSTRUCTIONS });
      registerTools(server, access);
      return server;
    },
    { onerror: (error) => console.error("mcp", error) },
  );
  return handler.fetch(request);
}
