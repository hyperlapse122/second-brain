import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { CaptureBox } from "@/components/capture-box";
import { DueChip, NoteRow } from "@/components/note-row";
import { PageHeader } from "@/components/page-header";
import { Checkbox } from "@/components/ui/checkbox";
import { formatDate, formatRelative, noteTitle, plainPreview } from "@/lib/format";
import { briefQuery, noteKeys, notesQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceScope } from "@/lib/workspace";
import { resolveNoteFn } from "@/server/fns/notes";
import type { NoteRow as Row } from "@/server/fns/rows";

export const Route = createFileRoute("/_app/")({
  loaderDeps: ({ search }) => ({ ws: search.ws }),
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(briefQuery(deps.ws)),
      context.queryClient.ensureQueryData(notesQuery({ workspace: deps.ws, limit: 8 })),
    ]),
  head: () => ({ meta: [{ title: "홈 · 세컨드 브레인" }] }),
  component: HomePage,
});

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 px-3">
        <h2 className="text-[0.8125rem] font-semibold text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function MoreLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
      {children}
      <ArrowRightIcon className="size-3" />
    </Link>
  );
}

function HomePage() {
  const { slug, current, workspaces } = useWorkspaceScope();
  const { data: brief } = useSuspenseQuery(briefQuery(slug));
  const { data: recent } = useSuspenseQuery(notesQuery({ workspace: slug, limit: 8 }));
  const wsColor = (id: string) => (current ? undefined : workspaces.find((w) => w.id === id)?.color);
  const tasks = [...brief.overdue, ...brief.upcoming];

  return (
    <>
      <PageHeader title="오늘" description={formatDate(Date.now())} />
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-6 md:px-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:py-8">
        <div className="flex min-w-0 flex-col gap-10">
          <CaptureBox />

          <Section
            title={brief.overdue.length > 0 ? `챙길 일 · 지난 것 ${brief.overdue.length}개` : "챙길 일 · 7일 안"}
            action={<MoreLink to="/notes">전체 노트</MoreLink>}
          >
            {tasks.length === 0 ? (
              <p className="px-3 text-sm text-muted-foreground">기한이 다가오는 일이 없어요. 여유로운 한 주네요.</p>
            ) : (
              <ul className="flex flex-col">
                {tasks.map((note) => (
                  <li key={note.id}>
                    <TaskRow note={note} wsColor={wsColor(note.workspaceId)} />
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="최근 기록" action={<MoreLink to="/notes">모두 보기</MoreLink>}>
            {recent.length === 0 ? (
              <p className="px-3 text-sm text-muted-foreground">아직 기록이 없어요. 위에 첫 생각을 적어 보세요.</p>
            ) : (
              <ul className="flex flex-col">
                {recent.map((note) => (
                  <li key={note.id}>
                    <NoteRow note={note} wsColor={wsColor(note.workspaceId)} />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        <aside className="flex flex-col gap-8 lg:pt-1">
          <Link
            to="/inbox"
            className="group flex items-center justify-between gap-4 rounded-xl border bg-ws-soft/60 px-4 py-3.5 transition-colors hover:bg-ws-soft"
          >
            <div className="flex flex-col">
              <span className="text-sm font-medium">인박스</span>
              <span className="text-xs text-muted-foreground">
                {brief.inbox.count === 0 ? "모두 정리했어요" : `정리할 기록 · 이번 주 ${brief.capturedThisWeek}개 기록`}
              </span>
            </div>
            <span className="flex items-center gap-2">
              <span className="text-2xl font-semibold tabular text-ws-ink">{brief.inbox.count}</span>
              <ArrowRightIcon className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </span>
          </Link>

          {brief.dreams.pending > 0 ? (
            <Link
              to="/dreams"
              className="group flex items-center justify-between gap-4 rounded-xl border px-4 py-3.5 transition-colors hover:bg-accent/70"
            >
              <div className="flex flex-col">
                <span className="text-sm font-medium">정리 제안</span>
                <span className="text-xs text-muted-foreground">승인을 기다리는 중복·모순·태그 정리</span>
              </div>
              <span className="flex items-center gap-2">
                <span className="text-2xl font-semibold tabular">{brief.dreams.pending}</span>
                <ArrowRightIcon className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </span>
            </Link>
          ) : null}

          <Section title="조용한 프로젝트">
            {brief.staleProjects.length === 0 ? (
              <p className="px-3 text-sm text-muted-foreground">모든 프로젝트가 2주 안에 움직였어요.</p>
            ) : (
              <ul className="flex flex-col">
                {brief.staleProjects.slice(0, 6).map((p) => (
                  <li key={p.id}>
                    <Link
                      to="/para/$containerId"
                      params={{ containerId: p.id }}
                      className="flex items-baseline justify-between gap-3 rounded-lg px-3 py-2 text-sm transition-colors hover:bg-accent/70"
                    >
                      <span className="truncate">{p.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular">
                        {formatRelative(p.lastActivityAt ?? p.createdAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="주간 리뷰" action={<MoreLink to="/reviews">리뷰</MoreLink>}>
            {brief.latestReview ? (
              <Link
                to="/notes/$noteId"
                params={{ noteId: brief.latestReview.id }}
                className="flex flex-col gap-1 rounded-lg px-3 py-2 transition-colors hover:bg-accent/70"
              >
                <span className="text-sm font-medium">{noteTitle(brief.latestReview)}</span>
                <span className="line-clamp-3 text-[0.8125rem] text-muted-foreground">
                  {plainPreview(brief.latestReview.preview)}
                </span>
              </Link>
            ) : (
              <p className="px-3 text-sm text-muted-foreground">일요일 저녁에 첫 리뷰가 써져요.</p>
            )}
          </Section>
        </aside>
      </div>
    </>
  );
}

function TaskRow({ note, wsColor }: { note: Row; wsColor?: string }) {
  const done = useBrainMutation(resolveNoteFn, { errorTitle: "완료로 바꾸지 못했어요", invalidate: noteKeys(note.id) });
  const checked = done.isPending || done.isSuccess;
  return (
    <div className="flex items-center gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-accent/70">
      <Checkbox checked={checked} disabled={checked} onCheckedChange={() => done.mutate({ id: note.id, action: "done" })} aria-label={`${noteTitle(note)} 완료`} />
      <Link
        to="/notes/$noteId"
        params={{ noteId: note.id }}
        className={checked ? "min-w-0 flex-1 truncate text-sm text-muted-foreground line-through" : "min-w-0 flex-1 truncate text-sm"}
      >
        {noteTitle(note)}
      </Link>
      {wsColor ? <span data-ws-color={wsColor} className="size-2 shrink-0 rounded-full bg-ws" aria-hidden /> : null}
      <DueChip dueAt={note.dueAt} />
    </div>
  );
}
