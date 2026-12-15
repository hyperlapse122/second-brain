import { createFileRoute } from "@tanstack/react-router";
import { InboundEmailCard } from "@/components/integrations/inbound-email-card";
import { AddIntegration } from "@/components/integrations/add-integration";
import { IntegrationList } from "@/components/integrations/integration-list";
import { IntegrationOauthAlert, integrationOauthSearch } from "@/components/integrations/oauth-alert";
import { useWorkspaceBySlug } from "@/lib/workspace";

export const Route = createFileRoute("/_app/settings/workspace/$slug/integrations")({
  validateSearch: integrationOauthSearch,
  component: IntegrationsPage,
});

function IntegrationsPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  const { oauth, integration } = Route.useSearch();
  return (
    <div className="grid gap-6">
      <IntegrationOauthAlert oauth={oauth} integration={integration} />
      <IntegrationList workspaceId={workspace.id} />
      <InboundEmailCard key={workspace.id} workspace={workspace} />
      {workspace.status === "archived" ? (
        <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">보관된 워크스페이스에는 새 연결을 추가할 수 없어요. 일반 탭에서 되살리면 다시 추가할 수 있어요.</p>
      ) : (
        <AddIntegration workspace={workspace} />
      )}
    </div>
  );
}
