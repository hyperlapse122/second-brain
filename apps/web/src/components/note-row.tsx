import { Link } from "@tanstack/react-router";
import { WsDot } from "@/components/ws-dot";
import { formatDue, formatRelative, noteTitle, plainPreview } from "@/lib/format";
import { NOTE_KIND_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { NoteRow as Row } from "@/server/fns/rows";
import { dueState, type DueState } from "@/shared/due";

const DUE_CLASS: Record<DueState, string> = {
  done: "text-muted-foreground line-through",
  overdue: "bg-destructive/10 text-destructive",
  soon: "bg-warning/15 text-warning",
  neutral: "bg-muted text-muted-foreground",
};

export function DueChip({ note, className }: { note: Pick<Row, "dueAt" | "doneAt" | "source">; className?: string }) {
  if (!note.dueAt) return null;
  const now = Date.now();
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full px-1.5 text-[0.6875rem] font-medium tabular whitespace-nowrap",
        DUE_CLASS[dueState({ ...note, dueAt: note.dueAt }, now)],
        className,
      )}
    >
      {formatDue(note.dueAt, now)}
    </span>
  );
}

export function NoteRowTitle({ note, wsColor, link = false }: { note: Row; wsColor?: string; link?: boolean }) {
  const title = noteTitle(note);
  const subline = [note.tags.map((t) => `#${t}`).join(" "), note.title ? plainPreview(note.preview).slice(0, 140) : ""]
    .filter(Boolean)
    .join(" · ");
  const titleClass = cn("block truncate text-sm font-medium", note.doneAt && "text-muted-foreground line-through");
  return (
    <div className="flex min-w-0 flex-1 items-start gap-2.5">
      {wsColor ? <WsDot color={wsColor} className="mt-1.5 size-2" /> : null}
      <div className="flex min-w-0 flex-col gap-0.5">
        {link ? (
          <Link
            to="/notes/$noteId"
            params={{ noteId: note.id }}
            className={cn(
              titleClass,
              "outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/60",
            )}
          >
            {title}
          </Link>
        ) : (
          <span className={titleClass}>{title}</span>
        )}
        {subline ? <p className="truncate text-xs text-muted-foreground">{subline}</p> : null}
      </div>
    </div>
  );
}

export function NoteRow({ note, wsColor, actions }: { note: Row; wsColor?: string; actions?: React.ReactNode }) {
  return (
    <div className="group/row relative flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg px-3 py-2.5 transition-colors hover:bg-accent/70">
      <NoteRowTitle note={note} wsColor={wsColor} link />
      <div className="flex shrink-0 items-center gap-2 pt-0.5 text-xs text-muted-foreground">
        <DueChip note={note} />
        <span className="hidden sm:inline">{NOTE_KIND_LABEL[note.kind]}</span>
        <span className="tabular hidden w-14 text-right md:inline">{formatRelative(note.createdAt)}</span>
      </div>
      {actions ? <div className="relative z-[1] flex basis-full items-center justify-end gap-1.5 sm:basis-auto">{actions}</div> : null}
    </div>
  );
}
