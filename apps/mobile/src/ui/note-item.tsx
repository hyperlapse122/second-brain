import type { NoteRow } from "@h82/brain-api";
import { Link, router } from "expo-router";
import { Alert, Platform, Pressable, StyleSheet } from "react-native";
import { bodyWithoutTitle, formatDue, formatRelative, plainPreview } from "../core/format";
import { suggestionOf } from "../core/suggestion";
import { acceptSuggestion, setDone, trashNote } from "../data/actions";
import { useCanWrite } from "../data/query";
import { Row } from "./row";
import { SymbolIcon } from "./symbol";
import { useTheme } from "./theme";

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

function Checkbox({ note }: { note: NoteRow }) {
  const theme = useTheme();
  const done = !!note.done;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done }}
      accessibilityLabel={`${titleOf(note)} 완료`}
      onPress={() => void setDone(note, !done)}
      android_ripple={{ color: theme.ripple, borderless: true, radius: 24 }}
      style={styles.checkbox}
    >
      <SymbolIcon name={done ? "taskDone" : "taskOpen"} size={24} color={done ? theme.accent : theme.secondary} />
    </Pressable>
  );
}

/**
 * One note in a list. A press opens it where this width shows notes. A long press offers triage: the system's context
 * menu on iOS, a dialog on Android.
 */
export function NoteItem({ note, selected, onOpen }: { note: NoteRow; selected?: boolean; onOpen: (id: string) => void }) {
  const canWrite = useCanWrite();
  const title = titleOf(note);
  const suggestion = suggestionOf(note);
  const preview = plainPreview(note.summary || bodyWithoutTitle(note.content, title));
  const row = {
    title,
    subtitle: preview === title ? "" : preview.slice(0, 120),
    detail: detailOf(note),
    titleLines: 2,
    selected,
    leading: note.kind === "task" && canWrite ? <Checkbox note={note} /> : undefined,
  };

  if (Platform.OS !== "ios") {
    const menu = () =>
      Alert.alert(
        title,
        undefined,
        [
          ...(suggestion ? [{ text: "제안 수락", onPress: () => void acceptSuggestion(note) }] : []),
          { text: "이동", onPress: () => moveNoteScreen(note.id) },
          { text: "삭제", style: "destructive" as const, onPress: () => void trashNote(note) },
        ],
        { cancelable: true },
      );
    return (
      <Row
        {...row}
        onPress={() => onOpen(note.id)}
        {...(canWrite ? { onLongPress: menu, accessibilityHint: "길게 눌러 정리할 수 있어요" } : {})}
      />
    );
  }

  return (
    <Link
      href={{ pathname: "/note/[id]", params: { id: note.id } }}
      asChild
      onPress={(event) => {
        event.preventDefault();
        onOpen(note.id);
      }}
    >
      <Link.Trigger>
        <Row {...row} />
      </Link.Trigger>
      {canWrite ? (
        <Link.Menu>
          {suggestion ? (
            <Link.MenuAction icon="sparkles" onPress={() => void acceptSuggestion(note)}>
              {`제안 수락: ${suggestionLabel(suggestion)}`}
            </Link.MenuAction>
          ) : null}
          <Link.MenuAction icon="folder" onPress={() => moveNoteScreen(note.id)}>
            이동
          </Link.MenuAction>
          <Link.MenuAction icon="trash" destructive onPress={() => void trashNote(note)}>
            삭제
          </Link.MenuAction>
        </Link.Menu>
      ) : null}
    </Link>
  );
}

const styles = StyleSheet.create({
  checkbox: { width: 52, minHeight: 48, alignItems: "center", justifyContent: "center", paddingLeft: 8 },
});
