import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  FolderKanbanIcon,
  HouseIcon,
  InboxIcon,
  MessageCircleQuestionIcon,
  NotebookTextIcon,
  PenLineIcon,
  RotateCcwIcon,
  SettingsIcon,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { WsDot } from "@/components/ws-dot";
import {
  CommandDialog,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { noteTitle } from "@/lib/format";
import { NOTE_KIND_LABEL } from "@/lib/labels";
import { recallQuery } from "@/lib/queries";
import { useCapture } from "@/lib/use-capture";
import { useWorkspaceScope } from "@/lib/workspace";

const PAGES = [
  { label: "홈", to: "/", icon: HouseIcon },
  { label: "인박스", to: "/inbox", icon: InboxIcon },
  { label: "노트", to: "/notes", icon: NotebookTextIcon },
  { label: "PARA", to: "/para", icon: FolderKanbanIcon },
  { label: "묻기", to: "/ask", icon: MessageCircleQuestionIcon },
  { label: "주간 리뷰", to: "/reviews", icon: RotateCcwIcon },
  { label: "설정", to: "/settings", icon: SettingsIcon },
] as const;

export default function CommandPaletteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const { current, workspaces, wsById, slug } = useWorkspaceScope();
  const navigate = useNavigate();
  const capture = useCapture();
  const search = useQuery({ ...recallQuery(deferred, { workspace: slug }), enabled: deferred.length >= 2 });
  const target = current ?? workspaces.find((w) => w.id === "ws_personal") ?? workspaces[0];
  const pages = PAGES.filter((p) => !query || p.label.toLowerCase().includes(query.trim().toLowerCase()));

  function setOpen(next: boolean) {
    onOpenChange(next);
    if (!next) setQuery("");
  }

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="기록 · 검색" description="무엇이든 적으면 인박스에 기록하거나 노트를 찾아요.">
      <Command shouldFilter={false} loop>
        <CommandInput value={query} onValueChange={setQuery} placeholder="떠오른 생각을 적거나, 노트를 찾아보세요" />
        <CommandList className="max-h-96">
          <CommandEmpty>{deferred.length >= 2 && search.isFetching ? "찾는 중…" : "결과가 없어요."}</CommandEmpty>
          {query.trim() ? (
            <CommandGroup heading="기록">
              <CommandItem
                value="__capture"
                onSelect={() => {
                  capture.mutate({ content: query.trim(), workspace: target?.id });
                  setOpen(false);
                }}
              >
                <PenLineIcon />
                <span className="truncate">
                  <span className="text-muted-foreground">인박스에 기록 ·</span> {query.trim()}
                </span>
                <CommandShortcut className="flex items-center gap-1.5">
                  <WsDot color={target?.color} className="size-2" />
                  {target?.name}
                </CommandShortcut>
              </CommandItem>
              <CommandItem
                value="__ask"
                onSelect={() => {
                  // A palette question starts its own conversation, so drop any thread the URL still carries.
                  void navigate({
                    to: "/ask",
                    search: ({ thread: _current, ...prev }: Record<string, unknown>) => ({ ...prev, q: query.trim() }),
                  });
                  setOpen(false);
                }}
              >
                <MessageCircleQuestionIcon />
                <span className="truncate">
                  <span className="text-muted-foreground">브레인에게 묻기 ·</span> {query.trim()}
                </span>
              </CommandItem>
            </CommandGroup>
          ) : null}
          {search.data && search.data.hits.length > 0 ? (
            <CommandGroup heading="노트">
              {search.data.hits.slice(0, 8).map(({ note }) => (
                <CommandItem
                  key={note.id}
                  value={note.id}
                  onSelect={() => {
                    void navigate({ to: "/notes/$noteId", params: { noteId: note.id } });
                    setOpen(false);
                  }}
                >
                  <WsDot color={wsById.get(note.workspaceId)?.color} className="size-2" />
                  <span className="truncate">{noteTitle(note)}</span>
                  <CommandShortcut>{NOTE_KIND_LABEL[note.kind]}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {pages.length > 0 ? (
            <CommandGroup heading="이동">
              {pages.map((page) => (
                <CommandItem
                  key={page.to}
                  value={`page:${page.to}`}
                  onSelect={() => {
                    void navigate({ to: page.to });
                    setOpen(false);
                  }}
                >
                  <page.icon />
                  {page.label}
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
