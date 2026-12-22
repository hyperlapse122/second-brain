import { Stack, useLocalSearchParams } from "expo-router";
import { ActivityIndicator } from "react-native";
import { useFilter, useNotes } from "../../../../data/query";
import { GroupedList } from "../../../../ui/grouped";
import { ComposeButton, ListHeader } from "../../../../ui/header";
import { useWide } from "../../../../ui/layout";
import { ListDetail } from "../../../../ui/list-detail";
import { NoteItem } from "../../../../ui/note-item";
import { Empty, Failed, Loading } from "../../../../ui/status";
import { StaleNotice } from "../../../../ui/stale";
import { useTheme } from "../../../../ui/theme";

/** `container` is a container id, `inbox`, or `all`. */
export default function NoteList() {
  const { container, title } = useLocalSearchParams<{ container: string; title?: string }>();
  const filter = useFilter();
  const wide = useWide();
  const theme = useTheme();
  // A container is in one workspace already; the filter narrows only the Inbox and the list of everything.
  const workspace = container === "inbox" || container === "all" ? filter : null;
  const query = useNotes(workspace, container === "all" ? null : container);
  const notes = query.data?.pages.flatMap((page) => page.notes) ?? [];
  return (
    <>
      <Stack.Screen options={{ title: title ?? (container === "inbox" ? "인박스" : "모든 노트"), headerLargeTitle: !wide }} />
      <ListHeader />
      <ListDetail>
        {({ onOpen, selected }) =>
          !query.data ? (
            query.isError ? (
              <Failed error={query.error} onRetry={() => void query.refetch()} />
            ) : (
              <Loading />
            )
          ) : notes.length === 0 ? (
            <Empty
              icon={container === "inbox" ? "inbox" : "note"}
              title={container === "inbox" ? "인박스가 비어 있어요" : "노트가 없어요"}
              {...(container === "inbox" ? { message: "다른 앱에서 공유한 내용이 여기에 모여요." } : {})}
            />
          ) : (
            <GroupedList
              sections={[{ key: "notes", data: notes }]}
              keyExtractor={(note) => note.id}
              renderRow={(note) => <NoteItem note={note} onOpen={onOpen} {...(selected === undefined ? {} : { selected: note.id === selected })} />}
              onRefresh={() => query.refetch()}
              onEndReached={() => {
                if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
              }}
              header={query.isError ? <StaleNotice error={query.error} /> : null}
              footer={query.isFetchingNextPage ? <ActivityIndicator color={theme.secondary} style={{ margin: 16 }} accessibilityLabel="더 불러오는 중" /> : null}
            />
          )
        }
      </ListDetail>
      <ComposeButton />
    </>
  );
}
