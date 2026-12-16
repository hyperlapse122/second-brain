import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { ownerAccess } from "../domain/access.ts";
import { registerTools } from "./tools.ts";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

const CORE_TOOLS = ["recall", "brief", "remember", "list_containers", "get"] as const;

describe("MCP tool alwaysLoad metadata", () => {
  it("keeps core tools always loaded and marks the rest for tool search", async () => {
    const server = new McpServer({ name: "test", version: "1.0.0" });
    registerTools(server, ownerAccess("mcp"));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      const coreTools: ReadonlySet<string> = new Set(CORE_TOOLS);
      const names = new Set(tools.map((tool) => tool.name));

      expect(tools.length).toBeGreaterThan(40);
      for (const name of CORE_TOOLS) expect(names.has(name)).toBe(true);
      for (const tool of tools) {
        const alwaysLoad = tool._meta?.["anthropic/alwaysLoad"];
        if (coreTools.has(tool.name)) expect(alwaysLoad).not.toBe(false);
        else expect(alwaysLoad).toBe(false);
      }
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});
