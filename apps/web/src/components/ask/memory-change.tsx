import type { UIMessage, UseChatReturn } from "@tanstack/ai-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArchiveXIcon, CheckIcon, FilePenLineIcon, FilePlusIcon, TriangleAlertIcon, Undo2Icon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { invalidateNotes } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { getNoteFn, trashNoteFn, undoNoteFn } from "@/server/fns/notes";
import type { CaptureNoteInput, DeprecateNoteInput, UpdateNoteInput } from "@/server/domain/ask-tools";
import { lineDiff } from "./line-diff";

export type ToolCall = Extract<UIMessage["parts"][number], { type: "tool-call" }>;
type Interrupt = UseChatReturn["interrupts"][number];
export type Approval = Extract<Interrupt, { kind: "server-tool-approval" }>;

/** A write the model proposed, as the server tool declared it. Inputs were validated by the server before the approval interrupt. */
type Proposal =
  | { tool: "update_note"; input: UpdateNoteInput; output?: { id: string; title: string; version: number } }
  | { tool: "deprecate_note"; input: DeprecateNoteInput; output?: { id: string; title: string; version: number } }
  | { tool: "capture_note"; input: CaptureNoteInput; output?: { id: string; title: string; supersedes: string | null } };

const WRITE_TOOLS = new Set<string>(["update_note", "deprecate_note", "capture_note"] satisfies Array<Proposal["tool"]>);

export function isWriteTool(part: ToolCall): boolean {
  return WRITE_TOOLS.has(part.name);
}

type Phase = "drafting" | "proposed" | "applying" | "applied" | "rejected" | "failed" | "undone" | "interrupted";

function proposalOf(part: ToolCall): Proposal | null {
  let input = part.input;
  if (input === undefined) {
    try {
      input = JSON.parse(part.arguments);
    } catch {
      return null;
    }
  }
  const output = part.output && !("error" in part.output) ? part.output : undefined;
  return { tool: part.name, input, output } as Proposal;
}

function phaseOf(part: ToolCall, approval: Approval | undefined, undone: boolean, streaming: boolean): Phase {
  if (undone) return "undone";
  if (part.approval?.approved === false) return "rejected";
  if (part.state === "error" || (part.output && typeof part.output === "object" && "error" in part.output)) return "failed";
  if (part.output !== undefined) return "applied";
  if (approval) return "proposed";
  if (part.approval?.approved === true) return "applying";
  // Approvals live in memory only, so a reload mid-proposal leaves a tool call that nothing will ever answer.
  if (!streaming) return "interrupted";
  return "drafting";
}

const HEADINGS: Record<Proposal["tool"], { icon: typeof FilePenLineIcon; title: (p: Proposal) => string }> = {
  update_note: { icon: FilePenLineIcon, title: () => "노트 고치기" },
  deprecate_note: { icon: ArchiveXIcon, title: () => "지난 정보로 표시" },
  capture_note: { icon: FilePlusIcon, title: (p) => (p.tool === "capture_note" && p.input.supersedes ? "새 노트로 대체" : "새 노트 저장") },
};

const PHASE_LABEL: Record<Phase, string> = {
  drafting: "준비 중",
  proposed: "승인 대기",
  applying: "적용 중",
  applied: "적용함",
  rejected: "거절함",
  failed: "실패",
  undone: "되돌림",
  interrupted: "중단됨",
};

export function MemoryChange({ part, approval, resuming, streaming }: { part: ToolCall; approval?: Approval; resuming: boolean; streaming: boolean }) {
  const proposal = proposalOf(part);
  const qc = useQueryClient();
  const undoNote = useServerFn(undoNoteFn);
  const trashNote = useServerFn(trashNoteFn);
  const undo = useMutation({
    mutationFn: async (p: Proposal) => {
      if (!p.output) return;
      if (p.tool === "capture_note") {
        await trashNote({ data: { id: p.output.id } });
        if (p.output.supersedes) await undoNote({ data: { id: p.output.supersedes } });
      } else {
        await undoNote({ data: { id: p.output.id } });
      }
    },
    onSettled: (_r, _e, p) =>
      Promise.all([
        invalidateNotes(qc, p.output?.id),
        p.tool === "capture_note" && p.output?.supersedes ? invalidateNotes(qc, p.output.supersedes) : null,
      ]),
  });
  if (!proposal) return null;

  const phase = phaseOf(part, approval, undo.isSuccess, streaming);
  const heading = HEADINGS[proposal.tool];
  const Icon = heading.icon;
  const error = part.output && typeof part.output === "object" && "error" in part.output ? String(part.output.error) : null;

  return (
    <section
      aria-label={heading.title(proposal)}
      className={cn("my-3 overflow-hidden rounded-xl border bg-card text-sm", phase === "proposed" && "border-ws/50 shadow-sm")}
    >
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="font-medium">{heading.title(proposal)}</span>
        <Badge variant={phase === "failed" ? "destructive" : phase === "applied" ? "default" : "secondary"} className="ml-auto">
          {phase === "drafting" || phase === "applying" ? <Spinner className="size-3" /> : null}
          {PHASE_LABEL[phase]}
        </Badge>
      </header>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        {proposal.input?.reason ? <p className="text-muted-foreground">{proposal.input.reason}</p> : null}
        <ProposalBody proposal={proposal} toolCallId={part.id} live={phase === "proposed"} />
        {error ? <p className="text-destructive">{error}</p> : null}
        {phase === "interrupted" ? (
          <p className="text-muted-foreground">새로고침으로 승인 대기 상태가 끝났어요. 다시 물어보면 새로 제안해요.</p>
        ) : null}
        {undo.error ? <p className="text-destructive">되돌리지 못했어요: {undo.error.message}</p> : null}
      </div>
      {phase === "proposed" || (phase === "applied" && proposal.output) ? (
        <footer className="flex items-center gap-2 border-t bg-muted/40 px-3 py-2">
          {phase === "proposed" ? (
            <>
              <Button size="sm" disabled={resuming} onClick={() => approval?.resolveInterrupt(true)}>
                <CheckIcon data-icon="inline-start" />
                승인
              </Button>
              <Button size="sm" variant="ghost" disabled={resuming} onClick={() => approval?.resolveInterrupt(false)}>
                <XIcon data-icon="inline-start" />
                거절
              </Button>
              <span className="ml-auto text-xs text-muted-foreground">승인하기 전에는 아무것도 바뀌지 않아요</span>
            </>
          ) : (
            <>
              <AppliedSummary proposal={proposal} />
              <Button size="sm" variant="outline" className="ml-auto" disabled={undo.isPending} onClick={() => undo.mutate(proposal)}>
                <Undo2Icon data-icon="inline-start" />
                되돌리기
              </Button>
            </>
          )}
        </footer>
      ) : null}
    </section>
  );
}

function AppliedSummary({ proposal }: { proposal: Proposal }) {
  const out = proposal.output;
  if (!out) return null;
  return (
    <Link to="/notes/$noteId" params={{ noteId: out.id }} className="min-w-0 truncate text-xs text-muted-foreground hover:text-foreground hover:underline">
      {out.title || out.id}
      {"version" in out ? ` · v${out.version}` : ""}
    </Link>
  );
}

/** The note as it was when the proposal arrived. Keyed by tool call, so later invalidations never move the "before" side. */
function useBefore(noteId: string | undefined, toolCallId: string) {
  const getNote = useServerFn(getNoteFn);
  return useQuery({
    queryKey: ["ask-before", toolCallId],
    queryFn: () => getNote({ data: { id: noteId! } }),
    enabled: Boolean(noteId),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

function ProposalBody({ proposal, toolCallId, live }: { proposal: Proposal; toolCallId: string; live: boolean }) {
  const targetId = proposal.tool === "capture_note" ? proposal.input.supersedes : proposal.input.id;
  const before = useBefore(targetId, toolCallId);
  const note = before.data?.note;

  if (targetId && before.isPending) return <p className="text-muted-foreground">노트를 불러오는 중…</p>;
  const target = note ? (
    <Link to="/notes/$noteId" params={{ noteId: note.id }} className="font-medium hover:underline">
      {note.title || note.id}
    </Link>
  ) : null;

  if (proposal.tool === "deprecate_note") {
    return <p>{target} 노트를 지난 정보(deprecated)로 표시해요. 지우지 않고 기록으로 남아요.</p>;
  }

  if (proposal.tool === "capture_note") {
    return (
      <>
        {target ? <p>{target} 노트를 지난 정보로 표시하고, 새 노트와 ‘대체함’으로 연결해요.</p> : null}
        {proposal.input.title ? <p className="font-medium">{proposal.input.title}</p> : null}
        <pre className="max-h-48 overflow-auto rounded-md bg-muted/60 p-2 font-sans whitespace-pre-wrap">{proposal.input.content}</pre>
      </>
    );
  }

  if (!note) return null;
  const { input } = proposal;
  const stale = live && note.version !== input.expectedVersion;
  const titleChanged = input.title !== undefined && input.title.trim() !== note.title;
  const tagsChanged = input.tags !== undefined && input.tags.join(",") !== note.tags.join(",");
  return (
    <>
      <p>
        {target} <span className="text-muted-foreground">v{input.expectedVersion}</span>
      </p>
      {stale ? (
        <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
          <TriangleAlertIcon className="size-4" aria-hidden />이 노트는 제안 뒤에 바뀌었어요(v{note.version}). 승인해도 적용되지 않아요.
        </p>
      ) : null}
      {titleChanged ? <Change label="제목" before={note.title} after={input.title!} /> : null}
      {tagsChanged ? <Change label="태그" before={note.tags.map((t) => `#${t}`).join(" ")} after={input.tags!.map((t) => `#${t}`).join(" ")} /> : null}
      {input.content !== undefined ? <ContentDiff before={note.content} after={input.content} /> : null}
    </>
  );
}

function Change({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-muted-foreground">{label}</span>
      <del className="text-red-700 dark:text-red-400">{before || "없음"}</del>
      <span aria-hidden>→</span>
      <ins className="text-green-700 no-underline dark:text-green-400">{after || "없음"}</ins>
    </p>
  );
}

function ContentDiff({ before, after }: { before: string; after: string }) {
  const rows = lineDiff(before.trim(), after.trim());
  if (rows.every((r) => r.op === "same" || r.op === "skip")) return <p className="text-muted-foreground">본문은 그대로예요.</p>;
  return (
    <div className="max-h-64 overflow-auto rounded-md border font-mono text-[0.8125rem] leading-relaxed" role="group" aria-label="본문 변경">
      {rows.map((row, k) =>
        row.op === "skip" ? (
          <div key={k} className="bg-muted/40 px-2 text-xs text-muted-foreground">
            ⋯ {row.count}줄 같음
          </div>
        ) : (
          <div
            key={k}
            className={cn(
              "px-2 whitespace-pre-wrap",
              row.op === "del" && "bg-red-500/10 text-red-800 dark:text-red-300",
              row.op === "add" && "bg-green-500/10 text-green-800 dark:text-green-300",
            )}
          >
            <span className="mr-2 select-none text-muted-foreground" aria-hidden>
              {row.op === "del" ? "−" : row.op === "add" ? "+" : " "}
            </span>
            <span className="sr-only">{row.op === "del" ? "삭제: " : row.op === "add" ? "추가: " : ""}</span>
            {row.text || " "}
          </div>
        ),
      )}
    </div>
  );
}
