import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { searchSchema, oneOf } from "@/lib/search";
import { ContainerFormDialog } from "@/components/para/container-form-dialog";
import { PageHeader } from "@/components/page-header";
import { WsDot } from "@/components/ws-dot";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate, formatRelative } from "@/lib/format";
import { CONTAINER_KIND_LABEL, type ContainerKind } from "@/lib/labels";
import { containersQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useWorkspaceScope } from "@/lib/workspace";

const TABS = ["project", "area", "resource", "archive"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { project: "프로젝트", area: "영역", resource: "자료", archive: "보관함" };
const TAB_HINT: Record<Tab, string> = {
  project: "목표와 기한이 있는 일",
  area: "끝없이 돌보는 책임",
  resource: "언젠가 쓸모 있을 주제",
  archive: "끝났거나 멈춘 것",
};

export const Route = createFileRoute("/_app/para/")({
  validateSearch: searchSchema<{ tab: (typeof TABS)[number] }>({ tab: oneOf(TABS) }),
  loaderDeps: ({ search }) => ({ ws: search.ws }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(containersQuery({ workspace: deps.ws })),
  head: () => ({ meta: [{ title: "PARA · 세컨드 브레인" }] }),
  component: ParaPage,
});

function ParaPage() {
  const { tab = "project" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { slug, current, wsById } = useWorkspaceScope();
  const { data: all } = useSuspenseQuery(containersQuery({ workspace: slug }));
  const shown = all
    .filter((c) => (tab === "archive" ? c.status === "archived" : c.status === "active" && c.kind === tab))
    .sort((a, b) =>
      tab === "project"
        ? (a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity)
        : (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt),
    );
  const counts = Object.fromEntries(
    TABS.map((t) => [t, all.filter((c) => (t === "archive" ? c.status === "archived" : c.status === "active" && c.kind === t)).length]),
  ) as Record<Tab, number>;
  const kindForNew: ContainerKind = tab === "archive" ? "project" : tab;

  return (
    <>
      <PageHeader
        title="PARA"
        description={TAB_HINT[tab]}
        actions={
          <ContainerFormDialog
            key={kindForNew}
            defaultKind={kindForNew}
            trigger={
              <Button size="sm">
                <PlusIcon data-icon="inline-start" />새 {CONTAINER_KIND_LABEL[kindForNew]}
              </Button>
            }
          />
        }
      />
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 md:px-6 lg:py-8">
        <Tabs value={tab} onValueChange={(v) => navigate({ search: (prev) => ({ ...prev, tab: v as Tab }) })}>
          <TabsList>
            {TABS.map((t) => (
              <TabsTrigger key={t} value={t}>
                {TAB_LABEL[t]}
                <span className="ml-1 text-xs text-muted-foreground tabular">{counts[t]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {shown.length === 0 ? (
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyTitle>{tab === "archive" ? "보관한 것이 없어요" : `${TAB_LABEL[tab]}가 아직 없어요`}</EmptyTitle>
              <EmptyDescription>
                {tab === "project"
                  ? "지금 진행 중인 일 하나를 프로젝트로 만들어 보세요. 노트가 갈 곳이 생겨요."
                  : tab === "archive"
                    ? "끝난 프로젝트를 보관하면 여기서 다시 찾을 수 있어요."
                    : TAB_HINT[tab]}
              </EmptyDescription>
            </EmptyHeader>
            {tab !== "archive" ? (
              <EmptyContent>
                <ContainerFormDialog defaultKind={tab} trigger={<Button variant="outline" size="sm">만들기</Button>} />
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <ul className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2">
            {shown.map((c) => {
              const ws = wsById.get(c.workspaceId);
              const overdue = c.deadlineAt && c.deadlineAt < Date.now() && c.status === "active";
              return (
                <li key={c.id} className="bg-card">
                  <Link
                    to="/para/$containerId"
                    params={{ containerId: c.id }}
                    className="flex h-full flex-col gap-2 px-5 py-4 transition-colors hover:bg-accent/60"
                  >
                    <div className="flex items-center gap-2">
                      {!current ? <WsDot color={ws?.color} className="size-2" /> : null}
                      <span className="truncate font-medium">{c.name}</span>
                      {tab === "archive" ? <span className="text-xs text-muted-foreground">{CONTAINER_KIND_LABEL[c.kind]}</span> : null}
                    </div>
                    {c.outcome || c.description ? (
                      <p className="line-clamp-2 text-[0.8125rem] text-muted-foreground">{c.outcome || c.description}</p>
                    ) : null}
                    <div className="mt-auto flex items-center gap-3 pt-1 text-xs text-muted-foreground tabular">
                      <span>노트 {c.noteCount}</span>
                      {c.deadlineAt ? <span className={cn(overdue && "text-destructive")}>마감 {formatDate(c.deadlineAt)}</span> : null}
                      <span className="ml-auto">{formatRelative(c.lastActivityAt ?? c.updatedAt)}</span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
