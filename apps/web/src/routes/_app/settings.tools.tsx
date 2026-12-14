import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AddMcpServer, IngestToolsStatus, McpServerList } from "@/components/tools/mcp-servers";
import { Alert, AlertDescription } from "@/components/ui/alert";

const search = z.object({
  oauth: z.enum(["connected", "denied", "stale", "failed"]).optional(),
  server: z.string().optional(),
});

const FAILURES = {
  denied: "로그인을 취소했거나 서버가 권한을 주지 않았어요. 다시 로그인해 보세요.",
  stale: "이미 쓴 로그인 링크예요. 아래에서 로그인을 다시 시작하세요.",
  failed: "OAuth 로그인을 끝내지 못했어요. 자세한 원인은 아래 서버 항목에 표시돼요.",
} as const;

export const Route = createFileRoute("/_app/settings/tools")({ validateSearch: search, component: ToolsPage });

function ToolsPage() {
  const { oauth, server } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-4 md:p-6">
      {oauth === "connected" ? (
        <Alert>
          <AlertDescription>{server ?? "MCP 서버"}에 로그인했어요. 읽기 전용 도구를 먼저 허용했으니 필요하면 아래에서 조정하세요.</AlertDescription>
        </Alert>
      ) : null}
      {oauth && oauth !== "connected" ? (
        <Alert variant="destructive">
          <AlertDescription>{FAILURES[oauth]}</AlertDescription>
        </Alert>
      ) : null}
      <IngestToolsStatus />
      <McpServerList />
      <AddMcpServer />
    </div>
  );
}
