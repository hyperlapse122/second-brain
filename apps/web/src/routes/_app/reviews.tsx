import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronDownIcon, SparklesIcon } from "lucide-react";
import { NoteMarkdown } from "@/components/markdown";
import { PageHeader } from "@/components/page-header";
import { WsDot } from "@/components/ws-dot";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { formatFullDate, plainPreview } from "@/lib/format";
import { noteKeys, reviewsQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceScope } from "@/lib/workspace";
import { generateReviewFn, type listReviewsFn } from "@/server/fns/reviews";

export const Route = createFileRoute("/_app/reviews")({
  loaderDeps: ({ search }) => ({ ws: search.ws }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(reviewsQuery(deps.ws)),
  head: () => ({ meta: [{ title: "주간 리뷰 · 세컨드 브레인" }] }),
  component: ReviewsPage,
});

type Review = Awaited<ReturnType<typeof listReviewsFn>>[number];

function splitReviews(reviews: Review[]): { thisWeek: Review[]; past: Review[] } {
  const weekAgo = Date.now() - 7 * 86_400_000;
  const seen = new Set<string>();
  const thisWeek = reviews.filter((r) => {
    if (r.createdAt < weekAgo || seen.has(r.workspaceId)) return false;
    seen.add(r.workspaceId);
    return true;
  });
  if (thisWeek.length === 0 && reviews[0]) thisWeek.push(reviews[0]);
  return { thisWeek, past: reviews.filter((r) => !thisWeek.includes(r)) };
}

function ReviewsPage() {
  const { slug, current, workspaces, wsById } = useWorkspaceScope();
  const { data: reviews } = useSuspenseQuery(reviewsQuery(slug));
  const mutation = useBrainMutation(generateReviewFn, {
    success: ({ noteId }) =>
      noteId
        ? { title: "리뷰를 썼어요", type: "success", timeout: 3000 }
        : { title: "이번 주는 돌아볼 기록이 없어요", description: "새 기록이나 기한이 생기면 다시 시도해 주세요.", timeout: 4000 },
    errorTitle: "리뷰를 쓰지 못했어요",
    invalidate: noteKeys(),
  });
  const active = workspaces.filter((w) => w.status === "active");
  const { thisWeek, past } = splitReviews(reviews);

  const action = current ? (
    <Button size="sm" onClick={() => mutation.mutate({ workspace: current.id })} disabled={mutation.isPending}>
      {mutation.isPending ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
      지금 쓰기
    </Button>
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" disabled={mutation.isPending} />}>
        {mutation.isPending ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
        지금 쓰기
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          {active.map((w) => (
            <DropdownMenuItem key={w.id} onClick={() => mutation.mutate({ workspace: w.id })}>
              <WsDot color={w.color} />
              {w.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      <PageHeader title="주간 리뷰" description="매주 일요일 저녁, 워크스페이스마다 자동으로 써요" actions={action} />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-12 px-4 py-6 md:px-6 lg:py-10">
        {reviews.length === 0 ? (
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyTitle>아직 리뷰가 없어요</EmptyTitle>
              <EmptyDescription>인박스, 지난 기한, 조용한 프로젝트를 한 장으로 돌아봐요. 지금 써 볼 수도 있어요.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            {thisWeek.map((r) => {
              const ws = wsById.get(r.workspaceId);
              return (
                <article key={r.id} data-ws-color={ws?.color} className="flex flex-col gap-4">
                  <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h2 className="text-lg font-semibold">
                      <Link to="/notes/$noteId" params={{ noteId: r.id }} className="hover:underline">
                        {formatFullDate(r.createdAt)}
                      </Link>
                    </h2>
                    <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                      <WsDot color={ws?.color} className="size-2" />
                      {ws?.name}
                    </span>
                  </header>
                  <NoteMarkdown source={r.content} />
                </article>
              );
            })}
            {past.length > 0 ? (
              <section aria-labelledby="past-reviews" className="flex flex-col gap-2">
                <h2 id="past-reviews" className="px-3 text-[0.8125rem] font-semibold text-muted-foreground">
                  지난 리뷰
                </h2>
                <ul className="flex flex-col">
                  {past.map((r) => {
                    const ws = wsById.get(r.workspaceId);
                    return (
                      <li key={r.id}>
                        <Link
                          to="/notes/$noteId"
                          params={{ noteId: r.id }}
                          className="flex flex-col gap-0.5 rounded-lg px-3 py-2.5 transition-colors hover:bg-accent/70"
                        >
                          <span className="flex items-center gap-2 text-sm font-medium">
                            {formatFullDate(r.createdAt)}
                            {!current ? (
                              <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                                <WsDot color={ws?.color} className="size-1.5" />
                                {ws?.name}
                              </span>
                            ) : null}
                          </span>
                          <span className="line-clamp-2 text-[0.8125rem] text-muted-foreground">{plainPreview(r.content.slice(0, 400))}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
