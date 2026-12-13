import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon, SearchIcon, XIcon } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { searchSchema, str, bool, oneOf } from "@/lib/search";
import { DueChip, NoteRowTitle } from "@/components/note-row";
import { PageHeader } from "@/components/page-header";
import { SimpleSelect } from "@/components/simple-select";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Toggle } from "@/components/ui/toggle";
import { formatRelative, noteTitle } from "@/lib/format";
import { CONTAINER_KIND_LABEL, NOTE_KIND_LABEL, NOTE_KINDS, NOTE_STATUS_LABEL, NOTE_STATUSES } from "@/lib/labels";
import { containersQuery, notesQuery, recallQuery, type NoteFilter } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useWorkspaceScope } from "@/lib/workspace";
import type { NoteRow } from "@/server/fns/rows";

type NotesSearch = {
  container: string;
  kind: NoteFilter["kind"] & string;
  status: NoteFilter["status"] & string;
  tag: string;
  trashed: boolean;
  q: string;
};

const validateNotesSearch = searchSchema<NotesSearch>({
  container: str,
  kind: oneOf(NOTE_KINDS),
  status: oneOf(NOTE_STATUSES),
  tag: str,
  trashed: bool,
  q: str,
});

function filterFrom(search: Partial<NotesSearch> & { ws?: string }): NoteFilter {
  return {
    workspace: search.ws,
    container: search.container,
    kind: search.kind as NoteFilter["kind"],
    status: search.status as NoteFilter["status"],
    tag: search.tag,
    trashed: search.trashed,
    limit: 500,
  };
}

export const Route = createFileRoute("/_app/notes/")({
  validateSearch: validateNotesSearch,
  loaderDeps: ({ search }) => ({ filter: filterFrom(search) }),
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(notesQuery(deps.filter)),
      context.queryClient.ensureQueryData(containersQuery({ workspace: deps.filter.workspace })),
    ]),
  head: () => ({ meta: [{ title: "노트 · 세컨드 브레인" }] }),
  component: NotesPage,
});

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric },
});
const helper = createColumnHelper<typeof features, NoteRow>();
const columns = helper.columns([
  helper.accessor((n) => noteTitle(n), { id: "title", header: "제목", sortFn: "alphanumeric" }),
  helper.accessor("containerId", { header: "위치", enableSorting: false }),
  helper.accessor("kind", { header: "종류" }),
  helper.accessor((n) => n.dueAt ?? undefined, { id: "due", header: "기한", sortUndefined: "last" }),
  helper.accessor("updatedAt", { header: "수정" }),
]);

const GRID = "grid grid-cols-[minmax(0,1fr)_7.5rem] md:grid-cols-[minmax(0,1fr)_10rem_5rem_6.5rem_5.5rem] gap-x-4";

function NotesPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { slug, current, wsById } = useWorkspaceScope();
  const filter = filterFrom({ ...search, ws: slug });
  const { data: listed } = useSuspenseQuery(notesQuery(filter));
  const { data: containers } = useSuspenseQuery(containersQuery({ workspace: slug }));
  const [draft, setDraft] = useState(search.q ?? "");
  const q = useDeferredValue(draft.trim());
  const recall = useQuery(
    recallQuery(q, {
      workspace: filter.workspace,
      container: filter.container,
      kind: filter.kind,
      status: filter.status,
      tag: filter.tag,
      trashed: filter.trashed,
    }),
  );
  const [sorting, setSorting] = useState<SortingState>([]);

  useEffect(() => {
    const id = setTimeout(() => {
      if ((search.q ?? "") !== q) void navigate({ search: (prev) => ({ ...prev, q: q || undefined }), replace: true });
    }, 300);
    return () => clearTimeout(id);
  }, [q, search.q, navigate]);

  const searching = q.length > 0;
  const data = useMemo(() => (searching ? (recall.data?.hits.map((h) => h.note) ?? []) : listed), [searching, listed, recall.data]);

  const table = useTable({ features, columns, data, state: { sorting }, onSortingChange: setSorting });
  const rows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 56,
    getItemKey: (index) => rows[index]!.id,
    overscan: 8,
  });

  const containerById = useMemo(() => new Map(containers.map((c) => [c.id, c])), [containers]);
  const tags = useMemo(() => [...new Set(listed.flatMap((n) => n.tags))].sort().slice(0, 200), [listed]);
  const setSearch = (patch: Partial<Partial<NotesSearch>>) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
  const activeFilters = [search.container, search.kind, search.status, search.tag, search.trashed].filter(Boolean).length;

  return (
    <div className="flex h-dvh flex-col">
      <PageHeader
        title={search.trashed ? "휴지통" : "노트"}
        description={searching ? (recall.isFetching ? "찾는 중…" : `검색 결과 ${rows.length}개`) : `${rows.length}개`}
      />
      <div className="flex flex-col gap-3 border-b px-4 py-3 md:px-6">
        <InputGroup className="max-w-xl">
          <InputGroupAddon>{recall.isFetching ? <Spinner /> : <SearchIcon />}</InputGroupAddon>
          <InputGroupInput
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="의미로 찾기 — 예: 지난달 결제 모듈 결정"
            aria-label="노트 검색"
          />
          {draft ? (
            <InputGroupAddon align="inline-end">
              <InputGroupButton size="icon-xs" aria-label="검색어 지우기" onClick={() => setDraft("")}>
                <XIcon />
              </InputGroupButton>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        <div className="flex flex-wrap items-center gap-2">
          <SimpleSelect
            placeholder="모든 위치"
            value={search.container ?? null}
            onChange={(v) => setSearch({ container: v ?? undefined })}
            options={[
              { value: "inbox", label: "인박스" },
              ...containers.map((c) => ({ value: c.id, label: `${c.name} · ${CONTAINER_KIND_LABEL[c.kind]}` })),
            ]}
          />
          <SimpleSelect
            placeholder="모든 종류"
            value={search.kind ?? null}
            onChange={(v) => setSearch({ kind: v ?? undefined })}
            options={NOTE_KINDS.map((k) => ({ value: k, label: NOTE_KIND_LABEL[k] }))}
          />
          <SimpleSelect
            placeholder="모든 상태"
            value={search.status ?? null}
            onChange={(v) => setSearch({ status: v ?? undefined })}
            options={NOTE_STATUSES.map((s) => ({ value: s, label: NOTE_STATUS_LABEL[s] }))}
          />
          {tags.length > 0 || search.tag ? (
            <SimpleSelect
              placeholder="모든 태그"
              value={search.tag ?? null}
              onChange={(v) => setSearch({ tag: v ?? undefined })}
              options={(search.tag && !tags.includes(search.tag) ? [search.tag, ...tags] : tags).map((t) => ({ value: t, label: `#${t}` }))}
            />
          ) : null}
          <Toggle
            size="sm"
            variant="outline"
            pressed={Boolean(search.trashed)}
            onPressedChange={(pressed) => setSearch({ trashed: pressed || undefined })}
          >
            휴지통
          </Toggle>
          {activeFilters > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSearch({ container: undefined, kind: undefined, status: undefined, tag: undefined, trashed: undefined })}
            >
              필터 지우기
            </Button>
          ) : null}
        </div>
      </div>

      <div role="table" aria-label="노트 목록" aria-rowcount={rows.length} className="flex min-h-0 flex-1 flex-col">
        <div role="row" className={cn(GRID, "border-b px-4 py-2 text-xs font-medium text-muted-foreground md:px-6")}>
          {table.getHeaderGroups()[0]!.headers.map((header) => {
            const sorted = header.column.getIsSorted();
            const hiddenOnMobile = header.id !== "title" && header.id !== "updatedAt";
            return (
              <div role="columnheader" key={header.id} className={cn(hiddenOnMobile && "hidden md:block", header.id === "updatedAt" && "text-right")}>
                {header.column.getCanSort() ? (
                  <button
                    type="button"
                    onClick={header.column.getToggleSortingHandler()}
                    className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                  >
                    <table.FlexRender header={header} />
                    {sorted === "asc" ? <ArrowUpIcon className="size-3" /> : sorted === "desc" ? <ArrowDownIcon className="size-3" /> : null}
                  </button>
                ) : (
                  <table.FlexRender header={header} />
                )}
              </div>
            );
          })}
        </div>
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {rows.length === 0 ? (
            <Empty className="py-20">
              <EmptyHeader>
                <EmptyTitle>{searching ? "맞는 노트가 없어요" : search.trashed ? "휴지통이 비었어요" : "노트가 없어요"}</EmptyTitle>
                <EmptyDescription>
                  {searching ? "다른 말로 찾아보거나 필터를 지워 보세요." : activeFilters > 0 ? "필터를 바꿔 보세요." : "⌘K로 첫 기록을 남겨 보세요."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((item) => {
                const note = rows[item.index]!.original;
                const container = note.containerId ? containerById.get(note.containerId) : undefined;
                return (
                  <div
                    key={item.key}
                    role="row"
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className="absolute inset-x-0"
                    style={{ transform: `translateY(${item.start}px)` }}
                  >
                    <Link
                      to="/notes/$noteId"
                      params={{ noteId: note.id }}
                      className={cn(GRID, "items-center border-b border-border/60 px-4 py-2.5 transition-colors hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none md:px-6")}
                    >
                      <div role="cell" className="flex min-w-0">
                        <NoteRowTitle note={note} wsColor={current ? undefined : wsById.get(note.workspaceId)?.color} />
                      </div>
                      <div role="cell" className="hidden truncate text-xs text-muted-foreground md:block">
                        {container ? container.name : "인박스"}
                      </div>
                      <div role="cell" className="hidden text-xs text-muted-foreground md:block">
                        {NOTE_KIND_LABEL[note.kind]}
                        {note.status !== "canonical" ? <span className="ml-1 opacity-70">· {NOTE_STATUS_LABEL[note.status]}</span> : null}
                      </div>
                      <div role="cell" className="hidden md:block">
                        <DueChip dueAt={note.dueAt} doneAt={note.doneAt} />
                      </div>
                      <div role="cell" className="text-right text-xs text-muted-foreground tabular">
                        {formatRelative(note.updatedAt)}
                      </div>
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
