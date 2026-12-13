import { createFileRoute } from "@tanstack/react-router";
import { AddIntegration } from "@/components/integrations/add-integration";
import { IntegrationList } from "@/components/integrations/integration-list";

export const Route = createFileRoute("/_app/settings/integrations")({ component: IntegrationsPage });

function IntegrationsPage() {
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-4 md:p-6">
      <IntegrationList />
      <AddIntegration />
    </div>
  );
}
