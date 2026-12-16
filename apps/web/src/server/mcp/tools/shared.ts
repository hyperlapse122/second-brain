import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NOTE_KINDS, NOTE_STATUSES } from "../../db/schema.ts";
import type { Access } from "../../domain/access.ts";
import { DomainError } from "../../domain/errors.ts";

export const GET_CHARS = 6000;
export const kind = z.enum(NOTE_KINDS);
export const status = z.enum(NOTE_STATUSES);
export const workspace = z.string().optional().describe("Workspace slug or id. Omit to use the default workspace (for reads: every workspace you may access).");
export const due = z.string().describe("ISO 8601 date or date-time, such as 2026-12-31 or 2026-12-31T09:00:00+09:00");

export interface Output {
  text: string;
  data?: Record<string, unknown>;
}

export interface ToolConfig<S extends z.ZodObject<z.ZodRawShape>> {
  title: string;
  description: string;
  input: S;
  write?: boolean;
  manage?: boolean;
  when?: boolean;
  idempotent?: boolean;
  destructive?: boolean;
  alwaysLoad?: boolean;
}

export type ToolFn = <S extends z.ZodObject<z.ZodRawShape>>(name: string, config: ToolConfig<S>, run: (args: z.infer<S>) => Promise<Output>) => void;

export interface ToolContext {
  access: Access;
  tool: ToolFn;
}

export function createToolContext(server: McpServer, access: Access): ToolContext {
  const fullAccess = access.workspaces === "all" && access.canWrite;
  const tool: ToolFn = (name, config, run) => {
    if (config.write && !access.canWrite) return;
    if (config.manage && !fullAccess) return;
    if (config.when === false) return;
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
        try {
          const out = await run(args as Parameters<typeof run>[0]);
          return { content: [{ type: "text", text: out.text }], ...(out.data ? { structuredContent: out.data } : {}) };
        } catch (error) {
          if (error instanceof DomainError) return { isError: true, content: [{ type: "text", text: error.message }] };
          console.error(`mcp tool ${name} failed`, error);
          return { isError: true, content: [{ type: "text", text: "Internal error. Try again; if it persists, tell the user." }] };
        }
      },
    );
  };
  return { access, tool };
}
