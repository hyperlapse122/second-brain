import { createFileRoute } from "@tanstack/react-router";
import { InboundEmailCard } from "@/components/push/inbound-email-card";
import { PushCard } from "@/components/push/push-card";

export const Route = createFileRoute("/_app/settings/notifications")({ component: NotificationsPage });

function NotificationsPage() {
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-4 md:p-6">
      <PushCard />
      <InboundEmailCard />
    </div>
  );
}
