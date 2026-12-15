import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, CheckIcon, PlusIcon, SparklesIcon, Trash2Icon, WandSparklesIcon } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from "react";
import { MentionMenu } from "@/components/mention/mention-menu";
import { useMention } from "@/components/mention/use-mention";
import { useMentionNotes } from "@/components/mention/use-mention-notes";
import { searchSchema, oneOf } from "@/lib/search";
import { NoteMarkdown } from "@/components/markdown";
import { PageHeader } from "@/components/page-header";
import { SimpleSelect } from "@/components/simple-select";
import { NoteRow } from "@/components/note-row";
import { WsDot } from "@/components/ws-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatRelative, noteTitle } from "@/lib/format";
import { CONTAINER_KIND_LABEL, NOTE_KIND_LABEL, sourceName, type ContainerKind } from "@/lib/labels";
import { namedContainerOnly } from "@/components/inbox/named-container";
import type { MentionItem } from "@/lib/mention";
import { containerMentionItems } from "@/lib/mention-candidates";
import { containersQuery, noteKeys, noteQuery, notesQuery, type ContainerOption } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useOrganize } from "@/lib/use-note-actions";
import { useWorkspaceScope, type Workspace } from "@/lib/workspace";
import { linkNotesFn } from "@/server/fns/notes";
import type { NoteRow as Row } from "@/server/fns/rows";
import { nameKey } from "@/shared/names";

const inboxFilter = (ws?: string) => ({ workspace: ws, container: "inbox", limit: 200 }) as const;

export const Route = createFileRoute("/_app/inbox")({
  validateSearch: searchSchema<{ view: "focus" | "list" }>({ view: oneOf(["focus", "list"]) }),
  loaderDeps: ({ search }) => ({ ws: search.ws }),
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(notesQuery(inboxFilter(deps.ws))),
      context.queryClient.ensureQueryData(containersQuery({ workspace: deps.ws, status: "active" })),
    ]),
  head: () => ({ meta: [{ title: "인박스 · 세컨드 브레인" }] }),
  component: InboxPage,
});

function awaitingFirstEnrich(note: Row): boolean {
  return note.enrichState === "pending" && note.enrichAttempts === 0 && Date.now() - note.createdAt < 120_000;
}

const NO_SUGGESTION = {
  preparing: "분류 제안을 준비하고 있어요…",
  retrying: "제안을 아직 만들지 못했어요. 밤사이 다시 시도할게요. 지금은 직접 골라 주세요.",
  manual: "어울리는 곳을 직접 골라 주세요.",
} as const;

function noSuggestionReason(note: Row): keyof typeof NO_SUGGESTION {
  if (awaitingFirstEnrich(note)) return "preparing";
  return note.enrichState === "pending" ? "retrying" : "manual";
}

/** What accepting the note's suggestion does: file it into a listed container, or create one first. */
interface Proposal {
  kind: ContainerKind;
  name: string;
  isNew: boolean;
  toastLabel: string;
}

function proposalOf(note: Row, containerById: Map<string, ContainerOption>): Proposal | undefined {
  const s = note.suggestion;
  if (!s) return undefined;
  if (s.type === "new") {
    const { kind, name } = s.container;
    // Accepting another note's proposal may already have made this container; accepting this one then reuses it.
    const made = [...containerById.values()].find(
      (c) => c.workspaceId === note.workspaceId && c.kind === kind && nameKey(c.name) === nameKey(name),
    );
    if (made) return { kind, name: made.name, isNew: false, toastLabel: made.name };
    return { kind, name, isNew: true, toastLabel: `새 ${CONTAINER_KIND_LABEL[kind]} ${name}` };
  }
  const c = containerById.get(s.containerId);
  return c ? { kind: c.kind, name: c.name, isNew: false, toastLabel: c.name } : undefined;
}

function InboxPage() {
  const { view = "focus" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { slug, current, wsById } = useWorkspaceScope();
  const listOptions = notesQuery(inboxFilter(slug));
  const { data: notes } = useSuspenseQuery({
    ...listOptions,
    refetchInterval: (query) => (query.state.data?.some(awaitingFirstEnrich) ? 4000 : false),
  });
  const { data: containers } = useSuspenseQuery(containersQuery({ workspace: slug, status: "active" }));
  const organize = useOrganize(listOptions.queryKey);
  const containerById = useMemo(() => new Map(containers.map((c) => [c.id, c])), [containers]);

  return (
    <>
      <PageHeader
        title="인박스"
        description={notes.length > 0 ? `정리할 기록 ${notes.length}개` : undefined}
        actions={
          <ToggleGroup
            value={[view]}
            onValueChange={(v) => v[0] && navigate({ search: (prev) => ({ ...prev, view: v[0] as "focus" | "list" }) })}
            size="sm"
            variant="outline"
          >
            <ToggleGroupItem value="focus">하나씩</ToggleGroupItem>
            <ToggleGroupItem value="list">목록</ToggleGroupItem>
          </ToggleGroup>
        }
      />
      <div className="mx-auto w-full max-w-3xl px-4 py-6 md:px-6 lg:py-10">
        {notes.length === 0 ? (
          <Empty className="py-20">
            <EmptyHeader>
              <span className="grid size-10 place-items-center rounded-full bg-ws-soft text-ws-ink">
                <CheckIcon className="size-5" />
              </span>
              <EmptyTitle>인박스가 비었어요</EmptyTitle>
              <EmptyDescription>새 기록은 여기로 모여요. 정리는 쌓였을 때 한 번에 해도 충분해요.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : view === "focus" ? (
          <FocusView
            notes={notes}
            containers={containers}
            containerById={containerById}
            wsById={wsById}
            showWorkspace={!current}
            organize={organize}
          />
        ) : (
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {notes.map((note) => (
              <li key={note.id}>
                <NoteRow
                  note={note}
                  wsColor={!current ? wsById.get(note.workspaceId)?.color : undefined}
                  actions={
                    <InboxRowActions
                      note={note}
                      containers={containers.filter((c) => c.workspaceId === note.workspaceId)}
                      proposal={proposalOf(note, containerById)}
                      organize={organize}
                    />
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

type Organize = ReturnType<typeof useOrganize>;

function FocusView({
  notes,
  containers,
  containerById,
  wsById,
  showWorkspace,
  organize,
}: {
  notes: Row[];
  containers: ContainerOption[];
  containerById: Map<string, ContainerOption>;
  wsById: Map<string, Workspace>;
  showWorkspace: boolean;
  organize: Organize;
}) {
  const [index, setIndex] = useState(0);
  const [startCount] = useState(notes.length);
  const done = Math.max(startCount - notes.length, 0);
  const safeIndex = Math.min(index, notes.length - 1);
  const upNext = notes.slice(safeIndex + 1, safeIndex + 4);
  const note = notes[safeIndex]!;
  const detail = useQuery(noteQuery(note.id));
  const proposal = proposalOf(note, containerById);
  const ws = wsById.get(note.workspaceId);
  const own = containers.filter((c) => c.workspaceId === note.workspaceId);
  const otherWorkspaces = [...wsById.values()].filter((w) => w.status === "active" && w.id !== note.workspaceId);
  const instructionInput = useRef<HTMLInputElement>(null);

  useInboxHotkeys({
    next: () => setIndex(Math.min(safeIndex + 1, notes.length - 1)),
    previous: () => setIndex(Math.max(safeIndex - 1, 0)),
    accept: proposal ? () => organize.mutate({ type: "accept", id: note.id, label: proposal.toastLabel }) : undefined,
    trash: () => organize.mutate({ type: "trash", id: note.id }),
    instruct: () => instructionInput.current?.focus(),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="tabular shrink-0">
            {safeIndex + 1} / {notes.length}
          </span>
          <div
            role="progressbar"
            aria-label="이번에 정리한 기록"
            aria-valuemin={0}
            aria-valuemax={startCount}
            aria-valuenow={done}
            className="h-1 w-full max-w-40 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-ws transition-[width] duration-300 ease-out-strong"
              style={{ width: `${startCount ? (done / startCount) * 100 : 0}%` }}
            />
          </div>
          {done > 0 ? <span className="tabular shrink-0 text-xs">{done}개 정리함</span> : null}
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="이전 기록" disabled={safeIndex === 0} onClick={() => setIndex(safeIndex - 1)}>
            <ArrowLeftIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="다음 기록"
            disabled={safeIndex >= notes.length - 1}
            onClick={() => setIndex(safeIndex + 1)}
          >
            <ArrowRightIcon />
          </Button>
        </div>
      </div>

      <article
        key={note.id}
        data-ws-color={ws?.color}
        className="animate-in fade-in-0 slide-in-from-bottom-1 rounded-xl border bg-card shadow-[0_1px_2px_oklch(0_0_0/0.04),0_8px_24px_-12px_oklch(0_0_0/0.12)] duration-200"
      >
        <header className="flex flex-wrap items-center gap-2 border-b px-5 py-3 text-xs text-muted-foreground">
          {showWorkspace && ws ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <WsDot color={ws.color} className="size-2" />
              {ws.name}
            </span>
          ) : null}
          <Badge variant="secondary">{NOTE_KIND_LABEL[note.kind]}</Badge>
          <span>{formatRelative(note.createdAt)}</span>
          {note.source !== "web" ? <span>· {sourceName(note.source)}</span> : null}
          <Link to="/notes/$noteId" params={{ noteId: note.id }} className="ml-auto underline-offset-4 hover:text-foreground hover:underline">
            자세히
          </Link>
        </header>
        <div className="flex flex-col gap-3 px-5 py-5">
          {note.title ? <h2 className="text-lg font-semibold">{note.title}</h2> : null}
          {detail.data ? (
            <div className="max-h-[45vh] overflow-y-auto">
              <NoteMarkdown source={detail.data.note.content} className={note.title ? undefined : "text-base"} />
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          )}
          {note.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {note.tags.map((t) => (
                <Badge key={t} variant="outline">
                  #{t}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
        <footer className="flex flex-col gap-3 border-t bg-muted/40 px-5 py-4">
          {proposal ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-sm">
                {proposal.isNew ? <PlusIcon className="size-4 text-ws" /> : <SparklesIcon className="size-4 text-ws" />}
                <span className="text-muted-foreground">제안</span>
                {proposal.isNew ? (
                  <span className="font-medium">
                    새 {CONTAINER_KIND_LABEL[proposal.kind]} ‘{proposal.name}’
                  </span>
                ) : (
                  <>
                    <span className="font-medium">{proposal.name}</span>
                    <span className="text-muted-foreground">· {CONTAINER_KIND_LABEL[proposal.kind]}</span>
                  </>
                )}
              </span>
              <Button size="sm" className="ml-auto" onClick={() => organize.mutate({ type: "accept", id: note.id, label: proposal.toastLabel })}>
                {proposal.isNew ? "새로 만들어 보내기" : "제안대로 보내기"} <Kbd className="ml-1">A</Kbd>
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{NO_SUGGESTION[noSuggestionReason(note)]}</p>
          )}
          <InstructionBox key={note.id} noteId={note.id} workspaceId={note.workspaceId} containers={own} organize={organize} inputRef={instructionInput} />
          <div className="flex flex-wrap items-center gap-2">
            <SimpleSelect
              ariaLabel="보낼 곳"
              value={null}
              onChange={(container) => container && organize.mutate({ type: "move", id: note.id, container, label: containers.find((c) => c.id === container)?.name })}
              placeholder="다른 곳으로 보내기…"
              options={own.map((c) => ({ value: c.id, label: `${c.name} · ${CONTAINER_KIND_LABEL[c.kind]}` }))}
            />
            {otherWorkspaces.length > 0 ? (
              <SimpleSelect
                ariaLabel="워크스페이스 옮기기"
                value={null}
                onChange={(workspace) => workspace && organize.mutate({ type: "move", id: note.id, workspace, container: null, label: wsById.get(workspace)?.name })}
                placeholder="워크스페이스 옮기기…"
                options={otherWorkspaces.map((w) => ({ value: w.id, label: w.name, icon: <WsDot color={w.color} className="size-2" /> }))}
              />
            ) : null}
            <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={() => organize.mutate({ type: "trash", id: note.id })}>
              <Trash2Icon data-icon="inline-start" />
              휴지통
            </Button>
          </div>
        </footer>
      </article>

      <p className="hidden items-center justify-center gap-3 text-xs text-muted-foreground md:flex">
        <span className="inline-flex items-center gap-1">
          <Kbd>J</Kbd>
          <Kbd>K</Kbd> 이동
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>A</Kbd> 제안 수락
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>I</Kbd> AI에게 말하기
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>#</Kbd> 휴지통
        </span>
      </p>

      {upNext.length > 0 ? (
        <section aria-label="다음 기록" className="mt-4 flex flex-col">
          <h3 className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">다음</h3>
          <ol className="flex flex-col">
            {upNext.map((next, offset) => (
              <li key={next.id}>
                <button
                  type="button"
                  onClick={() => setIndex(safeIndex + offset + 1)}
                  className="flex w-full items-baseline gap-3 rounded-md px-1 py-1.5 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                  style={{ opacity: 1 - offset * 0.22 }}
                >
                  {showWorkspace ? <WsDot color={wsById.get(next.workspaceId)?.color} className="size-1.5 shrink-0 translate-y-[-2px]" /> : null}
                  <span className="min-w-0 flex-1 truncate">{noteTitle(next)}</span>
                  <span className="tabular shrink-0 text-xs">{formatRelative(next.createdAt)}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

type InboxActions = { next: () => void; previous: () => void; accept?: () => void; trash: () => void; instruct: () => void };

const INBOX_KEYS: Partial<Record<string, keyof InboxActions>> = {
  j: "previous",
  ArrowLeft: "previous",
  k: "next",
  ArrowRight: "next",
  a: "accept",
  "#": "trash",
  Delete: "trash",
  i: "instruct",
};

function useInboxHotkeys(actions: InboxActions) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, [role=listbox], [role=menu], [contenteditable]")) return;
    // With a Korean IME on, J and K arrive as "ㅓ" and "ㅏ"; the physical key still identifies them.
    const name = INBOX_KEYS[event.key] ?? (event.code.startsWith("Key") ? INBOX_KEYS[event.code.slice(3).toLowerCase()] : undefined);
    const action = name ? actions[name] : undefined;
    if (!action) return;
    event.preventDefault();
    action();
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function InstructionBox({
  noteId,
  workspaceId,
  containers,
  organize,
  inputRef,
}: {
  noteId: string;
  workspaceId: string;
  containers: ContainerOption[];
  organize: Organize;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [draft, setDraft] = useState("");
  const [pickedContainers, setPickedContainers] = useState<MentionItem[]>([]);
  const pending =
    organize.isPending && organize.variables?.id === noteId && (organize.variables.type === "instruct" || organize.variables.type === "move");
  const link = useBrainMutation(linkNotesFn, { success: "연결했어요", errorTitle: "연결하지 못했어요", invalidate: noteKeys(noteId) });
  const noteMentions = useMentionNotes({ workspace: workspaceId, exclude: noteId });
  const items = useMemo(() => [...containerMentionItems(containers), ...noteMentions.items], [containers, noteMentions.items]);
  const mention = useMention({
    inputRef,
    ...noteMentions,
    items,
    onValueChange: setDraft,
    // A container's name goes into the instruction as written, which is how the model finds it; a note is linked at once.
    onPick: (item) => {
      if (item.kind === "container") {
        setPickedContainers((picked) => [...picked.filter((c) => c.id !== item.id), item]);
        return item.label;
      }
      link.mutate({ sourceId: noteId, targetId: item.id, type: "relates_to", keepExisting: true });
      return null;
    },
    onKeyDown: (e) => e.key === "Escape" && e.currentTarget.blur(),
  });
  const submit = () => {
    const instruction = draft.trim();
    if (!instruction || pending) return;
    // A name and nothing else needs no model to understand.
    const container = namedContainerOnly(instruction, pickedContainers);
    if (container) organize.mutate({ type: "move", id: noteId, container: container.id, label: container.label });
    else organize.mutate({ type: "instruct", id: noteId, instruction });
  };
  return (
    <form
      className="relative"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <InputGroup data-disabled={pending}>
        <InputGroupAddon>{pending ? <Spinner /> : <WandSparklesIcon />}</InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          value={draft}
          {...mention.inputProps}
          disabled={pending}
          maxLength={500}
          placeholder="AI에게 말하기 — 예: 이건 새 프로젝트야, G2 구매 끝났어"
          aria-label="이 기록을 어떻게 할지 말하기"
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="submit" size="icon-xs" variant="default" aria-label="보내기" disabled={!draft.trim() || pending}>
            <ArrowUpIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <MentionMenu mention={mention} />
    </form>
  );
}

function InboxRowActions({
  note,
  containers,
  proposal,
  organize,
}: {
  note: Row;
  containers: ContainerOption[];
  proposal?: Proposal | undefined;
  organize: Organize;
}) {
  return (
    <>
      {proposal ? (
        <Button size="sm" variant="secondary" onClick={() => organize.mutate({ type: "accept", id: note.id, label: proposal.toastLabel })}>
          {proposal.isNew ? <PlusIcon data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
          {proposal.isNew ? `새 ${CONTAINER_KIND_LABEL[proposal.kind]} ‘${proposal.name}’` : proposal.name}
        </Button>
      ) : null}
      <SimpleSelect
        ariaLabel="보낼 곳"
        value={null}
        onChange={(container) => container && organize.mutate({ type: "move", id: note.id, container, label: containers.find((c) => c.id === container)?.name })}
        placeholder="보내기…"
        options={containers.map((c) => ({ value: c.id, label: `${c.name} · ${CONTAINER_KIND_LABEL[c.kind]}` }))}
      />
      <Button variant="ghost" size="icon-sm" aria-label="휴지통으로" onClick={() => organize.mutate({ type: "trash", id: note.id })}>
        <Trash2Icon />
      </Button>
    </>
  );
}
