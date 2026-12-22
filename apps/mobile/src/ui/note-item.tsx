import type { NoteRow } from "@h82/brain-api";
import { router } from "expo-router";
import { bodyWithoutTitle, formatDue, formatRelative, plainPreview } from "../core/format";
import { suggestionOf } from "../core/suggestion";
import { acceptSuggestion, setDone, trashNote } from "../data/actions";
import { useCanWrite } from "../data/query";
import { Row } from "./row";
import type { RowAction } from "./row.types";

export const titleOf = (note: Pick<NoteRow, "title" | "content">) => note.title || plainPreview(note.content).slice(0, 80) || "제목 없음";

export const suggestionLabel = (suggested: NonNullable<NoteRow["suggested"]>) => ("new" in suggested ? `${suggested.name} (새로 만들기)` : suggested.name);

export const moveNoteScreen = (id: string) => router.push({ pathname: "/move", params: { id } });

/** When and where, then the suggestion. */
function detailOf(note: NoteRow): string {
  const now = Date.now();
  const meta = [
    note.done ? "완료" : note.due ? `기한 ${formatDue(Date.parse(note.due), now)}` : formatRelative(Date.parse(note.updated), now),
    note.container ?? "인박스",
  ].join(" · ");
  const suggestion = suggestionOf(note);
  return [meta, suggestion ? `제안: ${suggestionLabel(suggestion)}` : ""].filter(Boolean).join("\n");
}

export function NoteItem({ note, selected, onOpen }: { note: NoteRow; selected?: boolean; onOpen: (id: string) => void }) {
  const canWrite = useCanWrite();
  const title = titleOf(note);
  const suggestion = suggestionOf(note);
  const preview = plainPreview(note.summary || bodyWithoutTitle(note.content, title));
  const actions: RowAction[] = [];

  if (canWrite) {
    if (suggestion) {
      actions.push({ label: `제안 수락: ${suggestionLabel(suggestion)}`, icon: "sparkles", run: () => void acceptSuggestion(note) });
    }
    actions.push(
      { label: "이동", icon: "folder", run: () => moveNoteScreen(note.id) },
      { label: "삭제", icon: "trash", destructive: true, run: () => void trashNote(note) },
    );
  }

  return (
    <Row
      key={note.id}
      title={title}
      subtitle={preview === title ? undefined : preview.slice(0, 120)}
      detail={detailOf(note)}
      titleLines={2}
      selected={selected}
      task={note.kind === "task" && canWrite ? { done: !!note.done, toggle: () => void setDone(note, !note.done) } : undefined}
      onPress={() => onOpen(note.id)}
      actions={actions}
    />
  );
}
