import { createFileRoute } from "@tanstack/react-router";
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
      <AddIntegration workspaceId={workspace.id} />
    </div>
  );
}
