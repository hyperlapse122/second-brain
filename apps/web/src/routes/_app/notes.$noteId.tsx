import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { PenLineIcon, PinIcon, RotateCcwIcon, Trash2Icon, Undo2Icon, WandSparklesIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { NoteEditor } from "@/components/note/note-editor";
import { NoteLinks } from "@/components/note/note-links";
import { NoteSources } from "@/components/note/note-sources";
import { NoteMarkdown } from "@/components/markdown";
import { PageHeader } from "@/components/page-header";
import { SimpleSelect } from "@/components/simple-select";
import { WsDot } from "@/components/ws-dot";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { bodyWithoutTitle, formatFullDate, formatRelative, formatStamp, fromLocalInput, noteTitle, toLocalInput } from "@/lib/format";
import { actorName, CONTAINER_KIND_LABEL, EVENT_LABEL, NOTE_KIND_LABEL, NOTE_KINDS, NOTE_STATUS_LABEL, NOTE_STATUSES } from "@/lib/labels";
import { containersQuery, historyQuery, invalidateNotes, noteKeys, noteQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { cn } from "@/lib/utils";
import { useWorkspaceScope } from "@/lib/workspace";
import type { getNoteFn } from "@/server/fns/notes";
import {
  moveNoteFn,
  resolveNoteFn,
  restoreNoteFn,
  trashNoteFn,
  reconcileNoteFn,
  undoNoteFn,
  updateNoteFn,
} from "@/server/fns/notes";
import { MAX_RECONCILE_CHARS } from "@/shared/limits";

export const Route = createFileRoute("/_app/notes/$noteId")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(noteQuery(params.noteId)),
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData ? noteTitle(loaderData.note) : "노트"} · 세컨드 브레인` }] }),
  component: NotePage,
});

type Detail = Awaited<ReturnType<typeof getNoteFn>>;
type Patch = Parameters<typeof updateNoteFn>[0]["data"]["patch"];

function useNotePatch(id: string) {
  const qc = useQueryClient();
  const update = useServerFn(updateNoteFn);
  const key = noteQuery(id).queryKey;
  return useMutation({
    mutationFn: (patch: Patch) => update({ data: { id, patch } }),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<Detail>(key);
      if (previous) qc.setQueryData<Detail>(key, { ...previous, note: { ...previous.note, ...patch } });
      return { previous };
    },
    onError: (error, _patch, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      toast.add({ title: "저장하지 못했어요", description: error.message, type: "error" });
    },
    onSettled: () => invalidateNotes(qc, id),
  });
}

function NotePage() {
  const { noteId } = Route.useParams();
  const { data } = useSuspenseQuery(noteQuery(noteId));
  const { note, workspace, container } = data;
  const [editing, setEditing] = useState(false);
  const pinPatch = useNotePatch(note.id);
  const trashed = Boolean(note.deletedAt);

  const trashMutation = useBrainMutation(trashed ? restoreNoteFn : trashNoteFn, {
    success: trashed ? "복원했어요" : "휴지통으로 옮겼어요",
    errorTitle: trashed ? "복원하지 못했어요" : "휴지통으로 옮기지 못했어요",
    invalidate: noteKeys(note.id),
  });
  const toggleTrash = () => trashMutation.mutate({ id: note.id });

  const { wsById } = useWorkspaceScope();
  const wsColor = wsById.get(note.workspaceId)?.color;
  const body = bodyWithoutTitle(note);

  return (
    <div data-ws-color={wsColor} className="min-h-dvh bg-background">
      <PageHeader
        title={
          <span className="flex items-center gap-2 text-muted-foreground">
            <WsDot color={wsColor} className="size-2" />
            <span className="font-normal">{workspace.name}</span>
            <span className="text-border">/</span>
            {container ? (
              <Link to="/para/$containerId" params={{ containerId: container.id }} className="font-normal hover:text-foreground">
                {container.name}
              </Link>
            ) : (
              <Link to="/inbox" className="font-normal hover:text-foreground">
                인박스
              </Link>
            )}
          </span>
        }
        actions={
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-pressed={note.pinned}
                    aria-label={note.pinned ? "고정 해제" : "고정"}
                    disabled={trashed}
                    onClick={() => pinPatch.mutate({ pinned: !note.pinned })}
                    className={cn(note.pinned && "text-ws")}
                  />
                }
              >
                <PinIcon className={cn(note.pinned && "fill-current")} />
              </TooltipTrigger>
              <TooltipContent>{note.pinned ? "고정 해제" : "검색에서 먼저 보이게 고정"}</TooltipContent>
            </Tooltip>
            {!editing && !trashed ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <PenLineIcon data-icon="inline-start" />
                편집
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={toggleTrash} disabled={trashMutation.isPending}>
              {trashed ? <RotateCcwIcon data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
              {trashed ? "복원" : "휴지통"}
            </Button>
          </>
        }
      />

      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-6 md:px-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:py-10">
        <article className="flex min-w-0 flex-col gap-8">
          {trashed ? (
            <Alert>
              <Trash2Icon />
              <AlertTitle>휴지통에 있는 노트예요</AlertTitle>
              <AlertDescription>검색과 질문에서 빠져 있어요. 고치려면 먼저 복원해 주세요.</AlertDescription>
              <AlertAction>
                <Button size="sm" variant="outline" onClick={toggleTrash}>
                  복원
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          {editing ? (
            <NoteEditor note={note} onDone={() => setEditing(false)} />
          ) : (
            <>
              <header className="flex flex-col gap-2">
                <h1 className="text-2xl font-semibold leading-snug">{noteTitle(note)}</h1>
                <p className="text-sm text-muted-foreground">
                  {formatFullDate(note.createdAt)} 작성
                  {note.updatedAt !== note.createdAt ? ` · ${formatRelative(note.updatedAt)} 수정` : ""}
                  {note.client && note.client !== "dashboard" ? ` · ${note.client}` : ""}
                  {note.externalUrl ? (
                    <>
                      {" · "}
                      <a href={note.externalUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                        원본
                      </a>
                    </>
                  ) : null}
                </p>
              </header>

              {note.summary ? (
                <section aria-labelledby="layer-summary" className="rounded-xl bg-ws-soft/70 px-5 py-4">
                  <h2 id="layer-summary" className="mb-1.5 text-xs font-semibold text-ws-ink">
                    요약
                  </h2>
                  <p className="text-[0.9375rem] leading-relaxed">{note.summary}</p>
                </section>
              ) : null}

              {note.highlights.length > 0 ? (
                <section aria-labelledby="layer-highlights" className="flex flex-col gap-2">
                  <h2 id="layer-highlights" className="text-xs font-semibold text-muted-foreground">
                    하이라이트
                  </h2>
                  <ul className="flex flex-col gap-2">
                    {note.highlights.map((h, i) => (
                      <li key={i} className="text-[0.9375rem] leading-relaxed">
                        <mark className="rounded-sm bg-ws/15 box-decoration-clone px-1 text-foreground">{h}</mark>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {body ? (
                <section aria-label="본문">
                  {note.summary || note.highlights.length > 0 ? <Separator className="mb-6" /> : null}
                  <NoteMarkdown source={body} />
                </section>
              ) : null}

              {!trashed ? <ReconcileBox note={note} /> : null}
            </>
          )}
        </article>

        <aside className="flex flex-col gap-6 text-sm">
          <NoteMeta detail={data} disabled={trashed} />
          <Separator />
          <NoteLinks detail={data} />
          <Separator />
          {data.sources.length > 0 ? (
            <>
              <NoteSources detail={data} />
              <Separator />
            </>
          ) : null}
          <NoteHistory id={note.id} disabled={trashed} />
        </aside>
      </div>
    </div>
  );
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function NoteMeta({ detail, disabled }: { detail: Detail; disabled: boolean }) {
  const { note } = detail;
  const patch = useNotePatch(note.id);
  const { workspaces } = useWorkspaceScope();
  const containers = useQuery(containersQuery({ workspace: note.workspaceId }));
  const [tagDraft, setTagDraft] = useState(note.tags.join(", "));

  const moveMutation = useBrainMutation(moveNoteFn, { success: "옮겼어요", errorTitle: "옮기지 못했어요", invalidate: noteKeys(note.id) });
  const doneMutation = useBrainMutation(resolveNoteFn, { errorTitle: "완료 상태를 바꾸지 못했어요", invalidate: noteKeys(note.id) });

  return (
    <section className="flex flex-col gap-3" aria-label="속성">
      <MetaRow label="워크스페이스">
        <SimpleSelect
          className="w-full"
          disabled={disabled}
          value={note.workspaceId}
          onChange={(v) => v && v !== note.workspaceId && moveMutation.mutate({ id: note.id, workspace: v, container: null })}
          placeholder="워크스페이스"
          options={workspaces
            .filter((w) => w.status === "active" || w.id === note.workspaceId)
            .map((w) => ({ value: w.id, label: w.name, icon: <WsDot color={w.color} className="size-2" /> }))}
        />
      </MetaRow>
      <MetaRow label="위치">
        <SimpleSelect
          className="w-full"
          disabled={disabled}
          value={note.containerId}
          onChange={(v) => v !== note.containerId && moveMutation.mutate({ id: note.id, container: v })}
          placeholder="인박스"
          options={(containers.data ?? []).map((c) => ({
            value: c.id,
            label: `${c.name} · ${c.status === "archived" ? "보관됨" : CONTAINER_KIND_LABEL[c.kind]}`,
          }))}
        />
      </MetaRow>
      <MetaRow label="종류">
        <SimpleSelect
          className="w-full"
          disabled={disabled}
          value={note.kind}
          onChange={(v) => v && patch.mutate({ kind: v })}
          placeholder="종류"
          options={NOTE_KINDS.map((k) => ({ value: k, label: NOTE_KIND_LABEL[k] }))}
        />
      </MetaRow>
      <MetaRow label="상태">
        <SimpleSelect
          className="w-full"
          disabled={disabled}
          value={note.status}
          onChange={(v) => v && patch.mutate({ status: v })}
          placeholder="상태"
          options={NOTE_STATUSES.map((s) => ({ value: s, label: NOTE_STATUS_LABEL[s] }))}
        />
      </MetaRow>
      <MetaRow label="기한">
        <div className="flex items-center gap-2">
          <Input
            type="datetime-local"
            className="h-8 text-xs"
            disabled={disabled}
            defaultValue={toLocalInput(note.dueAt)}
            key={note.dueAt ?? "none"}
            onBlur={(e) => {
              const next = fromLocalInput(e.target.value);
              if (next !== note.dueAt) patch.mutate({ dueAt: next });
            }}
            aria-label="기한 (서울 시간)"
          />
        </div>
      </MetaRow>
      {note.dueAt || note.kind === "task" ? (
        <MetaRow label="완료">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={Boolean(note.doneAt)}
              disabled={disabled || doneMutation.isPending}
              onCheckedChange={(checked) => doneMutation.mutate({ id: note.id, action: checked ? "done" : "reopen" })}
            />
            {note.doneAt ? `${formatRelative(note.doneAt)} 완료` : "아직"}
          </label>
        </MetaRow>
      ) : null}
      <MetaRow label="태그">
        <Input
          className="h-8 text-xs"
          disabled={disabled}
          value={tagDraft}
          onChange={(e) => setTagDraft(e.target.value)}
          onBlur={() => {
            const tags = tagDraft.split(/[,\s]+/).map((t) => t.replace(/^#/, "").trim()).filter(Boolean);
            if (tags.join(",") !== note.tags.join(",")) patch.mutate({ tags });
          }}
          placeholder="쉼표로 구분"
          aria-label="태그"
        />
      </MetaRow>
    </section>
  );
}

function ReconcileBox({ note }: { note: Detail["note"] }) {
  const [text, setText] = useState("");
  const mutation = useBrainMutation(reconcileNoteFn, {
    success: (result) =>
      result.version === note.version
        ? { title: "바꿀 곳을 찾지 못했어요", description: "무엇을 더하거나 고칠지 조금 더 구체적으로 적어 주세요.", type: "warning" }
        : { title: "AI가 노트를 고쳤어요", description: "마음에 들지 않으면 기록 내역에서 되돌릴 수 있어요.", timeout: 4000 },
    errorTitle: "고치지 못했어요",
    invalidate: noteKeys(note.id),
    onSuccess: (result) => {
      if (result.version !== note.version) setText("");
    },
  });
  const pending = mutation.isPending;
  const submit = () => {
    if (text.trim() && !pending) mutation.mutate({ id: note.id, text: text.trim() });
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor="reconcile" className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <WandSparklesIcon className="size-3.5" />
        AI로 고치기
      </label>
      <Textarea
        id="reconcile"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
        disabled={pending}
        maxLength={MAX_RECONCILE_CHARS}
        placeholder="새로 알게 된 것이나 바뀐 점을 적으면 AI가 본문·요약·하이라이트에 맞춰 녹여 넣어요."
        className="min-h-16"
      />
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="outline" disabled={!text.trim() || pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "고치는 중" : "고치기"}
        </Button>
      </div>
    </form>
  );
}

function NoteHistory({ id, disabled }: { id: string; disabled: boolean }) {
  const history = useQuery(historyQuery(id));
  const mutation = useBrainMutation(undoNoteFn, {
    success: ({ undid }) => ({ title: `되돌렸어요 (${EVENT_LABEL[undid] ?? undid})`, timeout: 2500 }),
    errorTitle: "되돌리지 못했어요",
    invalidate: noteKeys(id),
  });
  const versions = history.data?.versions.length ?? 0;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="history-title">
      <div className="flex items-center justify-between">
        <h2 id="history-title" className="text-xs font-semibold text-muted-foreground">
          기록 내역
        </h2>
        <Button variant="ghost" size="xs" disabled={disabled || versions === 0 || mutation.isPending} onClick={() => mutation.mutate({ id })}>
          <Undo2Icon data-icon="inline-start" />
          마지막 변경 되돌리기
        </Button>
      </div>
      <ol className="flex flex-col gap-2">
        {(history.data?.events ?? []).slice(0, 12).map((ev) => (
          <li key={ev.id} className="flex items-baseline justify-between gap-3 text-xs">
            <span>
              {EVENT_LABEL[ev.action] ?? ev.action}
              <span className="ml-1.5 text-muted-foreground">{actorName(ev.actor)}</span>
            </span>
            <time className="shrink-0 text-muted-foreground tabular">{formatStamp(ev.createdAt)}</time>
          </li>
        ))}
      </ol>
    </section>
  );
}
