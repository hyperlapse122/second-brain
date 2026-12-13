import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { LinkIcon, PlusIcon, XIcon } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { SimpleSelect } from "@/components/simple-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { noteTitle } from "@/lib/format";
import { LINK_TYPE_LABEL, LINK_TYPES, type LinkType } from "@/lib/labels";
import { noteKeys, recallQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import type { getNoteFn } from "@/server/fns/notes";
import { linkNotesFn, unlinkNotesFn } from "@/server/fns/notes";

type Detail = Awaited<ReturnType<typeof getNoteFn>>;

export function NoteLinks({ detail }: { detail: Detail }) {
  const { note, links } = detail;
  const unlinkMutation = useBrainMutation(unlinkNotesFn, { errorTitle: "연결을 끊지 못했어요", invalidate: noteKeys(note.id) });

  return (
    <section className="flex flex-col gap-3" aria-labelledby="links-title">
      <div className="flex items-center justify-between">
        <h2 id="links-title" className="text-xs font-semibold text-muted-foreground">
          연결 {links.length > 0 ? <span className="tabular">{links.length}</span> : null}
        </h2>
        {!note.deletedAt ? <AddLink noteId={note.id} /> : null}
      </div>
      {links.length === 0 ? (
        <p className="text-xs text-muted-foreground">아직 연결된 노트가 없어요. 비슷한 노트는 정리할 때 자동으로 이어져요.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {links.map((l) => (
            <li key={`${l.sourceId}-${l.targetId}-${l.type}`} className="group flex items-center gap-2 rounded-md py-1">
              <span className="w-12 shrink-0 text-xs text-muted-foreground">{LINK_TYPE_LABEL[l.type]}</span>
              <Link to="/notes/$noteId" params={{ noteId: l.other.id }} className="min-w-0 flex-1 truncate hover:underline">
                {noteTitle({ title: l.other.title })}
              </Link>
              {l.provenance === "inferred" ? <span className="text-[0.6875rem] text-muted-foreground">자동</span> : null}
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="연결 끊기"
                className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => unlinkMutation.mutate({ sourceId: l.sourceId, targetId: l.targetId, type: l.type })}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AddLink({ noteId }: { noteId: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<LinkType>("relates_to");
  const q = useDeferredValue(query.trim());
  const results = useQuery({ ...recallQuery(q), enabled: open && q.length >= 2 });
  const mutation = useBrainMutation(linkNotesFn, {
    success: "연결했어요",
    errorTitle: "연결하지 못했어요",
    invalidate: noteKeys(noteId),
    onSuccess: () => {
      setOpen(false);
      setQuery("");
    },
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="xs" />}>
        <PlusIcon data-icon="inline-start" />
        연결
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-2 p-2">
        <div className="flex gap-2">
          <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="연결할 노트 찾기" className="h-8" />
          <SimpleSelect
            value={type}
            onChange={(v) => v && setType(v)}
            placeholder="관계"
            options={LINK_TYPES.map((t) => ({ value: t, label: LINK_TYPE_LABEL[t] }))}
          />
        </div>
        <ul className="flex max-h-64 flex-col overflow-y-auto">
          {(results.data?.hits ?? [])
            .filter((h) => h.note.id !== noteId)
            .map(({ note }) => (
              <li key={note.id}>
                <button
                  type="button"
                  onClick={() => mutation.mutate({ sourceId: noteId, targetId: note.id, type })}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                >
                  <LinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{noteTitle(note)}</span>
                </button>
              </li>
            ))}
          {q.length >= 2 && results.data && results.data.hits.length === 0 ? (
            <li className="px-2 py-3 text-center text-xs text-muted-foreground">찾는 노트가 없어요</li>
          ) : null}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
