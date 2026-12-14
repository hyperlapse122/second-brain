import { createFileRoute } from "@tanstack/react-router";
import { AddMcpServer, IngestToolsStatus, McpServerList } from "@/components/tools/mcp-servers";

export const Route = createFileRoute("/_app/settings/tools")({ component: ToolsPage });

function ToolsPage() {
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-4 md:p-6">
      <IngestToolsStatus />
      <McpServerList />
      <AddMcpServer />
    </div>
  );
}
