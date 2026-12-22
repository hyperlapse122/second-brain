import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { MoonStarIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { WsDot } from "@/components/ws-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { dreamsQuery, noteKeys } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceScope } from "@/lib/workspace";
import { DREAM_LIST_LIMIT } from "@/shared/dream";
import { isDreamInProgress, type DreamStatus } from "@/shared/enums";
import { resolveDreamProposalFn, runDreamsFn, type listDreamProposalsFn } from "@/server/fns/dreams";

/** The second list: what was applied, and what is being applied or reverted right now. */
const SHOWN_AFTER_PENDING: DreamStatus[] = ["applied", "applying", "reverting"];

export const Route = createFileRoute("/_app/dreams")({
  loaderDeps: ({ search }) => ({ ws: search.ws }),
  loader: ({ context, deps }) =>
    Promise.all([context.queryClient.ensureQueryData(dreamsQuery(deps.ws, "pending")), context.queryClient.ensureQueryData(dreamsQuery(deps.ws, SHOWN_AFTER_PENDING))]),
  head: () => ({ meta: [{ title: "정리 제안 · 세컨드 브레인" }] }),
  component: DreamsPage,
});

type Proposal = Awaited<ReturnType<typeof listDreamProposalsFn>>[number];

const KIND_LABEL = { merge: "중복 합치기", supersede: "최신 노트로 대체", retag: "태그 표기 통일", archive: "프로젝트 보관", move: "인박스 정리" } as const;

const DONE = {
  apply: "적용했어요",
  dismiss: "무시했어요",
  revert: "되돌렸어요",
} as const;

const foundText = ({ created, applied }: { created: number; applied: number }) =>
  [created > 0 ? `새 제안 ${created}건` : "", applied > 0 ? `태그 통일 ${applied}건` : ""].filter(Boolean).join(" · ");

function useDreamSweep(workspace: string | undefined) {
  const qc = useQueryClient();
  const runRound = useServerFn(runDreamsFn);
  const stopped = useRef(false);
  const [found, setFound] = useState({ created: 0, applied: 0 });
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);
  const sweep = useMutation({
    mutationFn: async () => {
      stopped.current = false;
      setStopping(false);
      setFound({ created: 0, applied: 0 });
      const total = { created: 0, applied: 0, failed: false };
      for (let more = true; more && !stopped.current; ) {
        const round = await runRound({ data: { workspace } });
        more = round.more;
        total.created += round.created;
        total.applied += round.applied;
        total.failed ||= round.failed > 0;
        await Promise.all((round.applied > 0 ? noteKeys() : [["dreams"], ["brief"]]).map((queryKey) => qc.invalidateQueries({ queryKey })));
        setFound({ created: total.created, applied: total.applied });
      }
      return total;
    },
    onSuccess: ({ failed, ...found }) =>
      toast.add({
        title: found.created + found.applied > 0 ? foundText(found) : failed ? "비교하지 못한 노트가 있어요" : "새로 정리할 것이 없어요",
        ...(failed ? { description: "일부 노트는 비교하지 못했어요. 다음 정리 때 다시 시도해요." } : {}),
        type: failed ? "warning" : "success",
        timeout: 4000,
      }),
    onError: (error) => toast.add({ title: "정리를 끝내지 못했어요", description: error.message, type: "error" }),
  });
  return {
    start: () => sweep.mutate(),
    stop: () => {
      stopped.current = true;
      setStopping(true);
    },
    running: sweep.isPending,
    stopping,
    found,
  };
}

function SweepButton({ workspace }: { workspace: string | undefined }) {
  const sweep = useDreamSweep(workspace);
  if (!sweep.running) {
    return (
      <Button size="sm" onClick={sweep.start}>
        <MoonStarIcon data-icon="inline-start" />
        지금 정리
      </Button>
    );
  }
  return (
    <>
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
        <Spinner />
        {foundText(sweep.found) || "찾는 중"}
      </span>
      <Button size="sm" variant="outline" disabled={sweep.stopping} onClick={sweep.stop}>
        {sweep.stopping ? "멈추는 중" : "멈추기"}
      </Button>
    </>
  );
}

function DreamsPage() {
  const { slug, current, wsById } = useWorkspaceScope();
  const { data: pending } = useSuspenseQuery(dreamsQuery(slug, "pending"));
  const { data: applied } = useSuspenseQuery(dreamsQuery(slug, SHOWN_AFTER_PENDING));
  const resolve = useBrainMutation(resolveDreamProposalFn, {
    success: (_, { action }) => ({ title: DONE[action], type: "success", timeout: 2500 }),
    errorTitle: "처리하지 못했어요",
    invalidate: noteKeys(),
  });
  const card = (p: Proposal) => (
    <li key={p.id}>
      <ProposalCard proposal={p} ws={current ? undefined : wsById.get(p.workspaceId)} busy={resolve.isPending && resolve.variables?.id === p.id} onResolve={(action) => resolve.mutate({ id: p.id, action })} />
    </li>
  );

  return (
    <>
      <PageHeader title="정리 제안" description="합칠 노트, 낡은 기록, 보관할 프로젝트, 인박스에 머문 노트는 적용해야 바뀌어요. 갈라진 태그 표기는 바로 통일하고, 아래에서 되돌릴 수 있어요" actions={<SweepButton key={slug} workspace={slug} />} />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-12 px-4 py-6 md:px-6 lg:py-10">
        {pending.length === 0 ? (
          <Empty className="py-16">
            <EmptyHeader>
              <span className="grid size-10 place-items-center rounded-full bg-ws-soft text-ws-ink">
                <MoonStarIcon className="size-5" />
              </span>
              <EmptyTitle>기다리는 제안이 없어요</EmptyTitle>
              <EmptyDescription>매일 새벽 3시 30분에 겹치거나 어긋난 기록과 오래 머문 프로젝트를 찾아봐요. 기다리지 않으려면 지금 정리를 누르세요.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-col gap-4">
            <ul className="flex flex-col gap-4">{pending.map(card)}</ul>
            {pending.length === DREAM_LIST_LIMIT ? <p className="px-3 text-sm text-muted-foreground">한 번에 최근 제안 {DREAM_LIST_LIMIT}건까지 보여요. 더 있으면 처리한 만큼 이어서 나타나요.</p> : null}
          </div>
        )}
        {applied.length > 0 ? (
          <section aria-labelledby="applied-dreams" className="flex flex-col gap-3">
            <h2 id="applied-dreams" className="px-3 text-[0.8125rem] font-semibold text-muted-foreground">
              최근 적용한 제안
            </h2>
            <ul className="flex flex-col gap-4">{applied.map(card)}</ul>
          </section>
        ) : null}
      </div>
    </>
  );
}

function ContainerLink({ id, titles }: { id: string; titles: Proposal["titles"] }) {
  return (
    <Link to="/para/$containerId" params={{ containerId: id }} className="font-medium underline-offset-2 hover:underline">
      {titles[id] ?? id}
    </Link>
  );
}

function NoteLink({ id, titles }: { id: string; titles: Proposal["titles"] }) {
  return (
    <Link to="/notes/$noteId" params={{ noteId: id }} className="font-medium underline-offset-2 hover:underline">
      {titles[id] ?? id}
    </Link>
  );
}

const COLLAPSED_CHARS = 400;
const COLLAPSED_LINES = 6;

/** The merged text replaces the kept note, so the owner can open all of it before applying. */
function MergedText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > COLLAPSED_CHARS || text.split("\n").length > COLLAPSED_LINES;
  return (
    <>
      <p className={cn("whitespace-pre-wrap text-[0.8125rem] text-muted-foreground", long && !open && "line-clamp-6")}>{text}</p>
      {long ? (
        <Button size="xs" variant="ghost" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "접기" : "전체 보기"}
        </Button>
      ) : null}
    </>
  );
}

function Preview({ proposal }: { proposal: Proposal }) {
  const { change, titles } = proposal;
  if (change.kind === "merge") {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p>
          <NoteLink id={change.keepId} titles={titles} />
          <span className="text-muted-foreground"> 노트에 합치고, </span>
          {change.absorbIds.map((id, i) => (
            <span key={id}>
              {i > 0 ? ", " : null}
              <NoteLink id={id} titles={titles} />
            </span>
          ))}
          <span className="text-muted-foreground"> 노트는 휴지통으로 옮겨요. 직접 만든 연결과 고정은 남는 노트로 옮겨요.</span>
        </p>
        <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/40 p-3">
          <span className="font-medium">{change.title || "제목 없음"}</span>
          <MergedText text={change.content} />
          {change.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-1">
              {change.tags.map((t) => (
                <Badge key={t} variant="secondary">
                  #{t}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }
  if (change.kind === "supersede") {
    return (
      <p className="text-sm">
        <NoteLink id={change.newerId} titles={titles} />
        <span className="text-muted-foreground"> 노트가 </span>
        <NoteLink id={change.olderId} titles={titles} />
        <span className="text-muted-foreground"> 노트를 대체해요. 오래된 노트는 폐기됨으로 표시돼요.</span>
      </p>
    );
  }
  if (change.kind === "archive") {
    return (
      <p className="text-sm">
        <ContainerLink id={change.containerId} titles={titles} />
        <span className="text-muted-foreground"> 프로젝트를 보관해요. 되돌리면 다시 진행 중이 돼요.</span>
      </p>
    );
  }
  if (change.kind === "move") {
    return (
      <p className="text-sm">
        <NoteLink id={change.noteId} titles={titles} />
        <span className="text-muted-foreground"> 노트를 </span>
        <ContainerLink id={change.containerId} titles={titles} />
        <span className="text-muted-foreground"> 컨테이너로 옮겨요.</span>
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-sm">
      {change.from.map((t) => (
        <Badge key={t} variant="outline">
          #{t}
        </Badge>
      ))}
      <span className="text-muted-foreground">→</span>
      <Badge variant="secondary">#{change.to}</Badge>
      <span className="text-muted-foreground">
        {proposal.status === "pending" ? `노트 ${proposal.affected ?? 0}개의 태그가 바뀌어요.` : `노트 ${Object.keys(proposal.applied ?? {}).length}개의 태그를 바꿨어요.`}
      </span>
    </p>
  );
}

function ProposalCard({
  proposal,
  ws,
  busy,
  onResolve,
}: {
  proposal: Proposal;
  ws: { name: string; color: string } | undefined;
  busy: boolean;
  onResolve: (action: "apply" | "dismiss" | "revert") => void;
}) {
  const isPending = proposal.status === "pending";
  const inProgress = isDreamInProgress(proposal.status);
  return (
    <article className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
        <Badge variant="outline">{KIND_LABEL[proposal.change.kind]}</Badge>
        {ws ? (
          <span className="inline-flex items-center gap-1.5">
            <WsDot color={ws.color} className="size-1.5" />
            {ws.name}
          </span>
        ) : null}
        <span className="tabular">{formatRelative(proposal.resolvedAt ?? proposal.createdAt)}</span>
      </header>
      <p className="text-sm">{proposal.reason}</p>
      <Preview proposal={proposal} />
      <footer className="flex justify-end gap-2">
        {inProgress ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Spinner />
            {proposal.status === "applying" ? "적용하는 중" : "되돌리는 중"}
          </span>
        ) : isPending ? (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onResolve("dismiss")}>
              무시
            </Button>
            <Button size="sm" disabled={busy} onClick={() => onResolve("apply")}>
              {busy ? <Spinner data-icon="inline-start" /> : null}
              적용
            </Button>
          </>
        ) : !proposal.revertible ? (
          <span className="text-xs text-muted-foreground">휴지통에서 영구 삭제된 노트나 없어진 컨테이너가 있어 되돌릴 수 없어요</span>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onResolve("revert")}>
            {busy ? <Spinner data-icon="inline-start" /> : null}
            되돌리기
          </Button>
        )}
      </footer>
    </article>
  );
}
