import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, StyleSheet } from "react-native";
import { useFilter, useRecall } from "../../../data/query";
import { GroupedList } from "../../../ui/grouped";
import { ListHeader } from "../../../ui/header";
import { ListDetail, type ListProps } from "../../../ui/list-detail";
import { NoteItem } from "../../../ui/note-item";
import { StaleNotice } from "../../../ui/stale";
import { Empty, Failed, Loading } from "../../../ui/status";

function useDebounced(value: string, ms: number): string {
  const [late, setLate] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setLate(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return late;
}

/** Centres a full-screen state in what the keyboard leaves free. */
const AboveKeyboard = ({ children }: { children: React.ReactNode }) => (
  <KeyboardAvoidingView behavior="padding" style={styles.fill}>
    {children}
  </KeyboardAvoidingView>
);

function Results({ query, onOpen, selected }: ListProps & { query: string }) {
  const recall = useRecall(query, useFilter());
  if (!query || !recall.data || recall.data.hits.length === 0) {
    return (
      <AboveKeyboard>
        {!query ? (
          <Empty icon="search" title="노트를 찾아보세요" message="낱말이나 문장으로 물어볼 수 있어요." />
        ) : recall.data ? (
          <Empty icon="search" title="찾은 노트가 없어요" message="다른 말로 찾아보세요." />
        ) : recall.isError ? (
          <Failed error={recall.error} onRetry={() => void recall.refetch()} />
        ) : (
          <Loading />
        )}
      </AboveKeyboard>
    );
  }
  return (
    <GroupedList
      sections={[{ key: "hits", data: recall.data.hits }]}
      keyboardInsets
      keyExtractor={(note) => note.id}
      header={recall.isError ? <StaleNotice error={recall.error} /> : null}
      renderRow={(note) => <NoteItem note={note} onOpen={onOpen} {...(selected === undefined ? {} : { selected: note.id === selected })} />}
    />
  );
}

export default function Search() {
  const [text, setText] = useState("");
  const query = useDebounced(text.trim(), 300);
  return (
    <>
      <Stack.Screen options={{ title: "검색", headerLargeTitle: false }} />
      <Stack.SearchBar
        placeholder="노트 검색"
        hideWhenScrolling={false}
        obscureBackground={false}
        autoCapitalize="none"
        onChangeText={(event) => setText(event.nativeEvent.text)}
        onCancelButtonPress={() => setText("")}
        onClose={() => setText("")}
      />
      <ListHeader />
      <ListDetail>{(list) => <Results query={query} {...list} />}</ListDetail>
    </>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
