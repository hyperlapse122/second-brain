import { Stack, useLocalSearchParams } from "expo-router";
import { NoteHeader } from "../../../../ui/header";
import { pushNote, useHandover } from "../../../../ui/layout";
import { NotePane } from "../../../../ui/note-view";

export default function NoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  useHandover({ kind: "note", id });
  return (
    <>
      <Stack.Screen options={{ title: "", headerLargeTitle: false }} />
      <NoteHeader id={id} />
      <NotePane id={id} openNote={pushNote} />
    </>
  );
}
