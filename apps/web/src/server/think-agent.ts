import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { accessFromGrant, PERSONAL_WORKSPACE_ID } from "./domain/access.ts";
import { collectTools, TOOL_INSTRUCTIONS } from "./mcp/tools.ts";

interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.core.JSONSchema.BaseSchema;
}

interface ToolResult {
  text: string;
  isError?: true;
}

const access = accessFromGrant(
  { workspaceIds: null, defaultWorkspaceId: PERSONAL_WORKSPACE_ID },
  { actor: "binding:think-agent", channel: "binding", client: "think-agent", canWrite: true },
);
const tools = collectTools(access, { allowManagement: false });

export class ThinkAgentEntrypoint extends WorkerEntrypoint<Env> {
  async catalog(): Promise<{ instructions: string; tools: ToolSpec[] }> {
    return {
      instructions: TOOL_INSTRUCTIONS,
      tools: Array.from(tools, ([name, { config }]) => ({
        name,
        description: config.description,
        inputSchema: z.toJSONSchema(config.input, { io: "input" }),
      })),
    };
  }

  async call(name: string, input: unknown): Promise<ToolResult> {
    const tool = tools.get(name);
    if (!tool) return { text: "Unknown tool", isError: true };
    const args = tool.config.input.safeParse(input);
    if (!args.success) return { text: `Invalid input: ${args.error.message}`, isError: true };
    const result = await tool.run(args.data);
    return result.isError ? { text: result.text, isError: true } : { text: result.text };
  }
}
