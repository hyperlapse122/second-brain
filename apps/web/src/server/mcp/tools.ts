import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { Access } from "../domain/access.ts";
import { DomainError } from "../domain/errors.ts";
import { registerDreamTools } from "./tools/dreams.ts";
import { registerManageTools } from "./tools/manage.ts";
import { registerNoteTools } from "./tools/notes.ts";
import { registerOrganizeTools } from "./tools/organize.ts";
import { registerOverviewTools } from "./tools/overview.ts";
import type { Output, ToolConfig, ToolContext } from "./tools/shared.ts";

export const TOOL_INSTRUCTIONS = `This is the user's second brain: durable memory shared by every AI agent they use.
- At the start of a session or task, call recall (and brief for planning work) to load relevant context about the user, their projects, and their preferences.
- Before answering questions about the user's past decisions, preferences, people, or plans, call recall first.
- When a durable fact, decision, preference, or task appears, call remember. Do not store chit-chat or things already stored.
- Memories live in workspaces, which are hard scopes (for example Personal or one client). Use list_workspaces to see which ones you may use, and never mix workspaces.
- Notes without a container wait in the workspace Inbox. Use list_containers to file them under projects, areas, or resources.`;

type ToolOutcome = (Output & { isError?: never }) | { text: string; isError: true; data?: never };

interface CollectedTool {
  config: ToolConfig<z.ZodObject<z.ZodRawShape>>;
  // The caller must validate args with config.input before running the tool.
  run: (args: unknown) => Promise<ToolOutcome>;
}

export function collectTools(access: Access, { allowManagement = true } = {}): ReadonlyMap<string, CollectedTool> {
  const tools = new Map<string, CollectedTool>();
  const fullAccess = access.workspaces === "all" && access.canWrite;
  const ctx: ToolContext = {
    access,
    tool(name, config, run) {
      if (config.write && !access.canWrite) return;
      if (config.manage && (!fullAccess || !allowManagement)) return;
      if (config.when === false) return;
      tools.set(name, {
        config,
        async run(args) {
          try {
            return await run(args as Parameters<typeof run>[0]);
          } catch (error) {
            if (error instanceof DomainError) return { isError: true, text: error.message };
            console.error(`tool ${name} failed`, error);
            return { isError: true, text: "Internal error. Try again; if it persists, tell the user." };
          }
        },
      });
    },
  };
  registerOrganizeTools(ctx);
  registerNoteTools(ctx);
  registerOverviewTools(ctx);
  registerDreamTools(ctx);
  registerManageTools(ctx);
  return tools;
}

export function registerTools(server: McpServer, access: Access): void {
  for (const [name, { config, run }] of collectTools(access)) {
    const write = Boolean(config.write);
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.input as z.ZodType,
        annotations: {
          readOnlyHint: !write,
          destructiveHint: config.destructive ?? false,
          idempotentHint: config.idempotent ?? !write,
          openWorldHint: false,
        },
        ...(config.alwaysLoad ? {} : { _meta: { "anthropic/alwaysLoad": false } }),
      },
      async (args): Promise<CallToolResult> => {
        const result = await run(args);
        const content = [{ type: "text" as const, text: result.text }];
        if (result.isError) return { isError: true, content };
        return { content, ...(result.data ? { structuredContent: result.data } : {}) };
      },
    );
  }
}
