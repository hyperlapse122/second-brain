import { Stack, useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { useFilter, useNotes } from "../../../../data/query";
import { GroupedList } from "../../../../ui/grouped";
import { ComposeButton, ListHeader } from "../../../../ui/header";
import { useWide } from "../../../../ui/layout";
import { ListDetail } from "../../../../ui/list-detail";
import { NoteItem } from "../../../../ui/note-item";
import { Empty, Failed, Loading } from "../../../../ui/status";
import { staleMessage } from "../../../../ui/stale";

/** `container` is a container id, `inbox`, or `all`. */
export default function NoteList() {
  const { container, title } = useLocalSearchParams<{ container: string; title?: string }>();
  const filter = useFilter();
  const wide = useWide();
  // A container is in one workspace already; the filter narrows only the Inbox and the list of everything.
  const workspace = container === "inbox" || container === "all" ? filter : null;
  const query = useNotes(workspace, container === "all" ? null : container);
  const pages = query.data?.pages;
  const notes = useMemo(() => {
    const seen = new Set<string>();
    return pages?.flatMap((page) => page.notes.filter((note) => {
      if (seen.has(note.id)) return false;
      seen.add(note.id);
      return true;
    })) ?? [];
  }, [pages]);
  const nextCursor = query.data?.pages.at(-1)?.next;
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
              key={JSON.stringify([workspace, container])}
              sections={[{ key: "notes", data: notes }]}
              keyExtractor={(note) => note.id}
              renderRow={(note) => <NoteItem note={note} onOpen={onOpen} {...(selected === undefined ? {} : { selected: note.id === selected })} />}
              onRefresh={() => query.refetch()}
              {...(nextCursor ? { nextPage: {
                cursor: nextCursor,
                load: () => void query.fetchNextPage({ cancelRefetch: false }),
                failed: query.isFetchNextPageError,
              } } : {})}
              header={query.isError ? staleMessage(query.error) : null}
              loadingMore={query.isFetchingNextPage}
            />
          )
        }
      </ListDetail>
      <ComposeButton />
    </>
  );
}
