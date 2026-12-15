import { createFileRoute, Link, notFound, Outlet } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { WsDot } from "@/components/ws-dot";
import { workspacesQuery } from "@/lib/queries";
import { useWorkspaceBySlug } from "@/lib/workspace";

export const Route = createFileRoute("/_app/settings/workspace/$slug")({
  loader: async ({ context: { queryClient }, params }) => {
    const known = (list: ReadonlyArray<{ slug: string }>) => list.some((w) => w.slug === params.slug);
    // A workspace made a moment ago is missing from the cached list, so a miss gets one fresh read before it is a 404.
    if (known(await queryClient.ensureQueryData(workspacesQuery()))) return;
    if (!known(await queryClient.fetchQuery({ ...workspacesQuery(), staleTime: 0 }))) throw notFound();
  },
  notFoundComponent: WorkspaceNotFound,
  component: WorkspaceSettingsLayout,
});

function WorkspaceNotFound() {
  return (
    <div className="flex flex-col items-start gap-2">
      <h2 className="font-semibold">워크스페이스를 찾을 수 없어요</h2>
      <p className="text-sm text-muted-foreground">주소가 바뀌었거나 없는 워크스페이스예요.</p>
      <Link to="/settings/workspaces" className="text-sm underline underline-offset-4">
        워크스페이스 관리로 가기
      </Link>
    </div>
  );
}

function WorkspaceSettingsLayout() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  return (
    <div data-ws-color={workspace.color} className="grid gap-6">
      <div className="flex items-center gap-2.5">
        <WsDot color={workspace.color} className="size-3" />
        <h2 className="text-lg font-semibold">{workspace.name}</h2>
        <span className="text-xs text-muted-foreground">/{workspace.slug}</span>
        {workspace.status === "archived" ? <Badge variant="outline">보관됨</Badge> : null}
      </div>
      <Outlet />
    </div>
  );
}
