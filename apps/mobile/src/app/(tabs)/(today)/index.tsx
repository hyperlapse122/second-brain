import type { NoteRow } from "@h82/brain-api";
import { router, Stack } from "expo-router";
import type { OutboxItem } from "../../../core/outbox";
import { outboxStore } from "../../../data/outbox";
import { useBrief, useFilter } from "../../../data/query";
import { useStore } from "../../../data/store";
import { sync } from "../../../data/sync";
import { GroupedList, type Section } from "../../../ui/grouped";
import { ComposeButton, ListHeader } from "../../../ui/header";
import { useWide } from "../../../ui/layout";
import { ListDetail, type ListProps } from "../../../ui/list-detail";
import { NoteItem } from "../../../ui/note-item";
import { OutboxRow } from "../../../ui/outbox-row";
import { Row } from "../../../ui/row";
import { StaleNotice } from "../../../ui/stale";
import { Empty, Failed, Loading } from "../../../ui/status";

type Item = { type: "note"; note: NoteRow } | { type: "outbox"; item: OutboxItem } | { type: "inbox"; count: number };

const notes = (list: NoteRow[]): Item[] => list.map((note) => ({ type: "note", note }));

function TodayList({ onOpen, selected }: ListProps) {
  const filter = useFilter();
  const brief = useBrief(filter);
  const outbox = useStore(outboxStore);
  const data = brief.data;

  const sections: Section<Item>[] = [];
  if (outbox.length > 0) sections.push({ key: "outbox", title: "보내기 대기", data: outbox.map((item) => ({ type: "outbox", item })) });
  if (data) {
    if (data.overdue.length > 0) sections.push({ key: "overdue", title: "지난 할 일", data: notes(data.overdue) });
    if (data.upcoming.length > 0) sections.push({ key: "upcoming", title: "다가오는 일정", data: notes(data.upcoming) });
    if (data.inbox.count > 0) sections.push({ key: "inbox", title: "인박스", data: [{ type: "inbox", count: data.inbox.count }, ...notes(data.inbox.oldest)] });
    if (data.latestReview) sections.push({ key: "review", title: "최근 주간 리뷰", data: notes([data.latestReview]) });
  }

  if (sections.length === 0) {
    if (data) return <Empty icon="taskDone" title="지금 챙길 것이 없어요" message={`이번 주에 ${data.capturedThisWeek}개를 기록했어요.`} />;
    return brief.isError ? <Failed error={brief.error} onRetry={() => void brief.refetch()} /> : <Loading />;
  }

  return (
    <GroupedList
      sections={sections}
      keyExtractor={(row) => (row.type === "note" ? row.note.id : row.type === "outbox" ? row.item.key : "inbox")}
      header={brief.isError ? <StaleNotice error={brief.error} /> : null}
      onRefresh={() => Promise.all([sync(), brief.refetch()])}
      renderRow={(row) => {
        if (row.type === "outbox") return <OutboxRow item={row.item} />;
        if (row.type === "inbox") {
          return (
            <Row
              icon="inbox"
              title="인박스 전체 보기"
              value={`${row.count}개`}
              chevron
              onPress={() => router.push({ pathname: "/list/[container]", params: { container: "inbox" } })}
            />
          );
        }
        return <NoteItem note={row.note} onOpen={onOpen} {...(selected === undefined ? {} : { selected: row.note.id === selected })} />;
      }}
    />
  );
}

export default function Today() {
  const wide = useWide();
  return (
    <>
      <Stack.Screen options={{ title: "오늘", headerLargeTitle: !wide }} />
      <ListHeader />
      <ListDetail>{(list) => <TodayList {...list} />}</ListDetail>
      <ComposeButton />
    </>
  );
}
