import { createFileRoute, Outlet, redirect, retainSearchParams } from "@tanstack/react-router";
import { searchSchema, str } from "@/lib/search";
import { AppSidebar } from "@/components/app-sidebar";
import { CommandPalette } from "@/components/command-palette";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { workspacesQuery } from "@/lib/queries";
import { useWorkspaceScope } from "@/lib/workspace";
import { getSession } from "@/server/fns/session";

export const Route = createFileRoute("/_app")({
  validateSearch: searchSchema<{ ws: string }>({ ws: str }),
  search: { middlewares: [retainSearchParams(["ws"])] },
  beforeLoad: async ({ location }) => {
    if (!(await getSession()).signedIn) throw redirect({ to: "/login", search: { next: location.href } });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(workspacesQuery()),
  component: AppLayout,
});

function AppLayout() {
  const { current } = useWorkspaceScope();
  return (
    <div data-ws-color={current?.color} className="min-h-dvh bg-background transition-colors duration-300">
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset className="bg-transparent">
          <Outlet />
        </SidebarInset>
        <CommandPalette />
      </SidebarProvider>
    </div>
  );
}
