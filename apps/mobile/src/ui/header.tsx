import { router, Stack } from "expo-router";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { suggestionOf } from "../core/suggestion";
import { acceptSuggestion, setDone, trashNote } from "../data/actions";
import { setPrefs } from "../data/prefs";
import { useCanWrite, useFilter, useNote, useWorkspaces } from "../data/query";
import { barIcons } from "./icons";
import { usePaneInsets } from "./insets";
import { useSelection, useWide } from "./layout";
import { moveNoteScreen, suggestionLabel } from "./note-item";
import { shareNote } from "./note-view";
import { SymbolIcon } from "./symbol";
import { useTheme } from "./theme";

/**
 * The right-hand bar items of a screen. They are system items with an icon and a title, so iOS can move them to the
 * side of iPhone Duo or into its overflow menu. A screen declares them once; `noteId` adds that note's actions.
 */
function HeaderItems({ noteId, list }: { noteId: string | null; list: boolean }) {
  const canWrite = useCanWrite();
  const filter = useFilter();
  const workspaces = useWorkspaces().data?.workspaces.filter((w) => w.status === "active") ?? [];
  const detail = useNote(noteId ?? "", noteId !== null).data;
  const note = detail?.note;
  const suggestion = note ? suggestionOf(note) : null;
  const filterName = workspaces.find((w) => w.slug === filter)?.name ?? "전체";
  return (
    <Stack.Toolbar placement="right">
      {detail ? (
        <Stack.Toolbar.Button icon={barIcons.share} onPress={() => shareNote(detail)}>
          공유
        </Stack.Toolbar.Button>
      ) : null}
      {detail && note && canWrite && !note.trashed ? (
        <Stack.Toolbar.Menu icon={barIcons.more} title="노트 정리">
          <Stack.Toolbar.Label>더보기</Stack.Toolbar.Label>
          {note.kind === "task" ? (
            <Stack.Toolbar.MenuAction onPress={() => void setDone(note, !note.done)}>{note.done ? "다시 열기" : "완료로 표시"}</Stack.Toolbar.MenuAction>
          ) : null}
          {suggestion ? (
            <Stack.Toolbar.MenuAction onPress={() => void acceptSuggestion(note)}>{`제안 수락: ${suggestionLabel(suggestion)}`}</Stack.Toolbar.MenuAction>
          ) : null}
          <Stack.Toolbar.MenuAction onPress={() => moveNoteScreen(note.id)}>이동</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction destructive onPress={() => void trashNote(note)}>
            삭제
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      ) : null}
      {list ? (
        <Stack.Toolbar.Menu icon={barIcons.filter} title="워크스페이스">
          <Stack.Toolbar.Label>{filterName}</Stack.Toolbar.Label>
          <Stack.Toolbar.MenuAction isOn={filter === null} onPress={() => setPrefs({ filterWorkspace: null })}>
            전체
          </Stack.Toolbar.MenuAction>
          {workspaces.map((w) => (
            <Stack.Toolbar.MenuAction key={w.id} isOn={filter === w.slug} onPress={() => setPrefs({ filterWorkspace: w.slug })}>
              {w.name}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      ) : null}
      {list && canWrite && Platform.OS === "ios" ? (
        <Stack.Toolbar.Button icon={barIcons.compose} onPress={() => router.push("/capture")}>
          새 노트
        </Stack.Toolbar.Button>
      ) : null}
      {list ? (
        <Stack.Toolbar.Button icon={barIcons.settings} onPress={() => router.push("/settings")}>
          설정
        </Stack.Toolbar.Button>
      ) : null}
    </Stack.Toolbar>
  );
}

/** For a list screen. Beside the list on a wide window, the selected note's actions join the bar. */
export function ListHeader() {
  const wide = useWide();
  const selected = useSelection();
  return <HeaderItems list noteId={wide ? selected : null} />;
}

export const NoteHeader = ({ id }: { id: string }) => <HeaderItems list={false} noteId={id} />;

/** Android writes a new note from a floating button; iOS from the bar. */
export function ComposeButton() {
  const theme = useTheme();
  const canWrite = useCanWrite();
  const insets = usePaneInsets();
  if (Platform.OS === "ios" || !canWrite) return null;
  return (
    <View style={[styles.fab, { right: insets.right + 16, backgroundColor: theme.fill }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="새 노트"
        onPress={() => router.push("/capture")}
        android_ripple={{ color: theme.ripple }}
        style={styles.fabPress}
      >
        <SymbolIcon name="add" size={24} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fab: { position: "absolute", bottom: 16, borderRadius: 16, overflow: "hidden", elevation: 4 },
  fabPress: { width: 56, height: 56, alignItems: "center", justifyContent: "center" },
});
