import { createFileRoute } from "@tanstack/react-router";
import { InboundEmailCard } from "@/components/push/inbound-email-card";
import { PushCard } from "@/components/push/push-card";

export const Route = createFileRoute("/_app/settings/notifications")({ component: NotificationsPage });

function NotificationsPage() {
  return (
    <div className="grid gap-6">
      <PushCard />
      <InboundEmailCard />
    </div>
  );
}
