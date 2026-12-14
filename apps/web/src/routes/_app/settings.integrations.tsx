import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AddIntegration } from "@/components/integrations/add-integration";
import { IntegrationList } from "@/components/integrations/integration-list";
import { Alert, AlertDescription } from "@/components/ui/alert";

const search = z.object({
  oauth: z.enum(["connected", "denied", "stale", "failed"]).optional(),
  integration: z.string().optional(),
});

const FAILURES = {
  denied: "로그인을 취소했거나 권한이 허용되지 않았어요. 다시 로그인해 보세요.",
  stale: "이미 쓴 로그인 링크예요. 아래에서 로그인을 다시 시작하세요.",
  failed: "Microsoft 로그인을 끝내지 못했어요. 자세한 원인은 아래 연결 항목에 표시돼요.",
} as const;

export const Route = createFileRoute("/_app/settings/integrations")({ validateSearch: search, component: IntegrationsPage });

function IntegrationsPage() {
  const { oauth, integration } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-4 md:p-6">
      {oauth === "connected" ? (
        <Alert>
          <AlertDescription>{integration ?? "Microsoft 365"}에 로그인했어요. 이제 지금 동기화하거나 15분 주기를 기다리면 됩니다.</AlertDescription>
        </Alert>
      ) : null}
      {oauth && oauth !== "connected" ? (
        <Alert variant="destructive">
          <AlertDescription>{FAILURES[oauth]}</AlertDescription>
        </Alert>
      ) : null}
      <IntegrationList />
      <AddIntegration />
    </div>
  );
}
