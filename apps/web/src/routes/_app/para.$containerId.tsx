import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, PenLineIcon } from "lucide-react";
import { NoteRow } from "@/components/note-row";
import { PageHeader } from "@/components/page-header";
import { ContainerFormDialog } from "@/components/para/container-form-dialog";
import { WsDot } from "@/components/ws-dot";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { formatFullDate } from "@/lib/format";
import { CONTAINER_KIND_LABEL } from "@/lib/labels";
import { containerQuery, notesQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { cn } from "@/lib/utils";
import { useWorkspaceScope } from "@/lib/workspace";
import { updateContainerFn } from "@/server/fns/organize";

const notesIn = (containerId: string) => notesQuery({ container: containerId, limit: 200 });

export const Route = createFileRoute("/_app/para/$containerId")({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(containerQuery(params.containerId)),
      context.queryClient.ensureQueryData(notesIn(params.containerId)),
    ]).then(([container]) => container),
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData?.name ?? "PARA"} · 세컨드 브레인` }] }),
  component: ContainerPage,
});

function ContainerPage() {
  const { containerId } = Route.useParams();
  const { data: c } = useSuspenseQuery(containerQuery(containerId));
  const { data: notes } = useSuspenseQuery(notesIn(containerId));
  const { wsById } = useWorkspaceScope();
  const ws = wsById.get(c.workspaceId);
  const archived = c.status === "archived";
  const archive = useBrainMutation(updateContainerFn, {
    success: archived ? "다시 꺼냈어요" : "보관함으로 옮겼어요",
    errorTitle: archived ? "다시 꺼내지 못했어요" : "보관하지 못했어요",
    invalidate: [["containers"], ["container", c.id], ["brief"]],
  });
  const overdue = c.deadlineAt && c.deadlineAt < Date.now() && !archived;

  return (
    <div data-ws-color={ws?.color} className="min-h-dvh bg-background">
      <PageHeader
        title={
          <span className="flex items-center gap-2 font-normal text-muted-foreground">
            <Link to="/para" search={(prev) => ({ ...prev, tab: archived ? ("archive" as const) : c.kind })} className="hover:text-foreground">
              {archived ? "보관함" : CONTAINER_KIND_LABEL[c.kind]}
            </Link>
            <span className="text-border">/</span>
            <span className="truncate text-foreground">{c.name}</span>
          </span>
        }
        actions={
          <>
            <ContainerFormDialog
              initial={c}
              trigger={
                <Button variant="outline" size="sm">
                  <PenLineIcon data-icon="inline-start" />
                  고치기
                </Button>
              }
            />
            <Button variant="ghost" size="sm" onClick={() => archive.mutate({ id: c.id, patch: { status: archived ? "active" : "archived" } })} disabled={archive.isPending}>
              {archived ? <ArchiveRestoreIcon data-icon="inline-start" /> : <ArchiveIcon data-icon="inline-start" />}
              {archived ? "다시 꺼내기" : "보관"}
            </Button>
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-4 py-6 md:px-6 lg:py-10">
        <header className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <WsDot color={ws?.color} className="size-2" />
            {ws?.name}
          </div>
          <h1 className="text-2xl font-semibold">{c.name}</h1>
          {c.kind === "project" && (c.outcome || c.deadlineAt) ? (
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
              {c.outcome ? (
                <>
                  <dt className="text-muted-foreground">완료 기준</dt>
                  <dd>{c.outcome}</dd>
                </>
              ) : null}
              {c.deadlineAt ? (
                <>
                  <dt className="text-muted-foreground">마감</dt>
                  <dd className={cn("tabular", overdue && "text-destructive")}>
                    {formatFullDate(c.deadlineAt)}
                    {overdue ? " · 지났어요" : ""}
                  </dd>
                </>
              ) : null}
            </dl>
          ) : null}
          {c.description ? <p className="max-w-prose text-[0.9375rem] leading-relaxed text-muted-foreground">{c.description}</p> : null}
        </header>

        <section className="flex flex-col gap-2">
          <h2 className="px-3 text-[0.8125rem] font-semibold text-muted-foreground">
            노트 <span className="tabular">{notes.length}</span>
          </h2>
          {notes.length === 0 ? (
            <Empty className="py-12">
              <EmptyHeader>
                <EmptyTitle>아직 노트가 없어요</EmptyTitle>
                <EmptyDescription>인박스에서 기록을 이곳으로 보내거나, 기록할 때 위치로 골라 주세요.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col">
              {notes.map((n) => (
                <li key={n.id}>
                  <NoteRow note={n} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
