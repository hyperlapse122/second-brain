import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { AboveKeyboard } from "./above-keyboard";
import { PaneEdges } from "./insets";
import { useHandover, useOpenNote, useSelection, useWide } from "./layout";
import { NotePane } from "./note-view";
import { Empty } from "./status";
import { useTheme } from "./theme";

const LEFT = { left: true, right: false };
const RIGHT = { left: false, right: true };

export interface ListProps {
  onOpen: (id: string) => void;
  /** The note shown beside the list, or undefined when there is no pane. */
  selected: string | null | undefined;
}

/**
 * A list, with its open note beside it on a wide window. The split is at the window's centre, so iPhone Duo's fold
 * falls between the panes.
 */
export function ListDetail({ children }: { children: (list: ListProps) => ReactNode }) {
  useHandover({ kind: "list" });
  const wide = useWide();
  const { width } = useWindowDimensions();
  const selected = useSelection();
  const onOpen = useOpenNote();
  const theme = useTheme();
  if (!wide) return children({ onOpen, selected: undefined });
  return (
    <View style={[styles.row, { backgroundColor: theme.background }]}>
      <View style={{ width: width / 2 }}>
        <PaneEdges value={LEFT}>{children({ onOpen, selected })}</PaneEdges>
      </View>
      <View style={[styles.detail, { borderLeftColor: theme.separator }]}>
        <PaneEdges value={RIGHT}>
          {selected ? (
            <NotePane key={selected} id={selected} openNote={onOpen} />
          ) : (
            // The search field and keyboard cover both panes.
            <AboveKeyboard style={styles.fill}>
              <Empty icon="note" title="노트를 선택하세요" />
            </AboveKeyboard>
          )}
        </PaneEdges>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row" },
  detail: { flex: 1, borderLeftWidth: StyleSheet.hairlineWidth },
  fill: { flex: 1 },
});
