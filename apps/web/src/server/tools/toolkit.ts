import type { AnyServerTool, ChatMCPOptions, ChatMiddleware } from "@tanstack/ai";
import { openMcpSources } from "./mcp-servers.ts";
import type { CollectedSource } from "./sources.ts";
import { fetchPageTool, findMentions, hasBrowser, hasMentions } from "./web.ts";

const MCP_RESULT_CHARS = 8_000;

/** Everything one agent run gets beyond the brain's own tools, plus the material it gathered. */
export interface Toolkit {
  tools: AnyServerTool[];
  mcp: ChatMCPOptions | undefined;
  middleware: ChatMiddleware[];
  sources: CollectedSource[];
}

export interface ToolkitInput {
  /** The owner's own words. `fetch_page` only reaches URLs and sites they mention. */
  texts: readonly string[];
  /** MCP servers scoped to other workspaces stay out. */
  workspaceIds: readonly string[];
  /** MCP servers act with the owner's credentials, so only the owner's own session may use them. */
  mcp: boolean;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export async function openToolkit({ texts, workspaceIds, mcp }: ToolkitInput): Promise<Toolkit> {
  const sources: CollectedSource[] = [];
  const collect = (source: CollectedSource) => sources.push(source);
  const holdsPrivateData = () => sources.some((s) => s.via === "mcp");
  const mentions = findMentions(texts);
  const tools: AnyServerTool[] =
    hasBrowser() && hasMentions(mentions) ? [fetchPageTool(mentions, collect, { exactOnly: holdsPrivateData })] : [];
  const clients = mcp ? await openMcpSources(workspaceIds) : [];

  const recordMcpResults: ChatMiddleware = {
    name: "record-mcp-results",
    onAfterToolCall(_ctx, info) {
      if (!info.ok || !info.tool?.metadata?.mcp) return;
      collect({
        ref: `${info.toolName} ${info.toolCall.function.arguments}`.slice(0, 300),
        via: "mcp",
        url: null,
        title: String(info.tool.metadata.mcp.title ?? info.toolName),
        content: asText(info.result).slice(0, MCP_RESULT_CHARS),
      });
    },
  };

  return {
    tools,
    mcp: clients.length
      ? {
          clients,
          onDiscoveryError: (error) => console.error("MCP tool discovery failed", error),
        }
      : undefined,
    middleware: [recordMcpResults],
    sources,
  };
}
