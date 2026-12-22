import type { NoteDetail } from "@h82/brain-api";
import { router } from "expo-router";
import { RefreshControl, ScrollView, Share, StyleSheet, View } from "react-native";
import { toApiError } from "../core/api-error";
import { bodyWithoutTitle, formatDue, fullDate } from "../core/format";
import { containerKindLabel, kindLabel, linkLabel, sourceLabel, statusLabel } from "../core/labels";
import { linkTarget } from "../core/links";
import { suggestionOf } from "../core/suggestion";
import { acceptSuggestion, restoreNote, setDone } from "../data/actions";
import { useCanWrite, useNote, useWorkspaces } from "../data/query";
import { sessionStore } from "../data/session";
import { useStore } from "../data/store";
import { Button } from "./button";
import { usePaneInsets } from "./insets";
import { Markdown } from "./markdown";
import { moveNoteScreen, suggestionLabel, titleOf } from "./note-item";
import { openExternal } from "./open-link";
import { DetailRow } from "./detail-row";
import { Empty, Failed, Loading } from "./status";
import { Txt } from "./text";
import { useTheme } from "./theme";

export function shareNote({ note }: NoteDetail) {
  const message = [titleOf(note), note.content, note.url].filter(Boolean).join("\n\n");
  void Share.share({ title: titleOf(note), message }).catch(() => {});
}

function Card({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.card, { backgroundColor: theme.surface }]}>{children}</View>;
}

function Heading({ children }: { children: string }) {
  return (
    <Txt variant="footnote" tone="secondary" accessibilityRole="header" style={styles.heading}>
      {children}
    </Txt>
  );
}

function Body({ detail, openNote }: { detail: NoteDetail; openNote: (id: string) => void }) {
  const { note, links } = detail;
  const canWrite = useCanWrite();
  const workspaces = useWorkspaces().data?.workspaces;
  const session = useStore(sessionStore);
  const origin = session.status === "signedIn" ? session.origin : "";
  const source = note.url ? linkTarget(note.url, origin) : null;
  const suggestion = suggestionOf(note);
  const workspace = workspaces?.find((w) => w.slug === note.workspace)?.name ?? note.workspace;
  const meta = [kindLabel(note.kind), note.status === "canonical" ? "" : statusLabel(note.status), workspace, note.container ?? "인박스"];
  const dates = [fullDate(Date.parse(note.created)), sourceLabel(note.source)];
  return (
    <>
      <View style={styles.header}>
        <Txt variant="title" accessibilityRole="header" selectable>
          {titleOf(note)}
        </Txt>
        <Txt variant="footnote" tone="secondary">
          {meta.filter(Boolean).join(" · ")}
        </Txt>
        <Txt variant="footnote" tone="secondary">
          {dates.join(" · ")}
        </Txt>
        {note.tags.length > 0 ? (
          <Txt variant="footnote" tone="accent">
            {note.tags.map((tag) => `#${tag}`).join("  ")}
          </Txt>
        ) : null}
        {note.due || note.done ? (
          <Txt variant="callout">
            {note.done ? `완료: ${fullDate(Date.parse(note.done))}` : `기한: ${formatDue(Date.parse(note.due!), Date.now())}`}
          </Txt>
        ) : null}
      </View>

      {note.trashed ? (
        <Card>
          <Txt variant="headline">휴지통에 있는 노트예요</Txt>
          {canWrite ? <Button label="되돌리기" onPress={() => void restoreNote(note)} /> : null}
        </Card>
      ) : null}

      {canWrite && !note.trashed && note.kind === "task" ? (
        <Button label={note.done ? "다시 열기" : "완료로 표시"} kind={note.done ? "plain" : "filled"} onPress={() => void setDone(note, !note.done)} />
      ) : null}

      {canWrite && !note.trashed && note.container === null ? (
        <Card>
          {suggestion ? (
            <>
              <Txt variant="footnote" tone="secondary">
                제안
              </Txt>
              <Txt variant="headline">
                {"new" in suggestion ? `${containerKindLabel(suggestion.kind)} · ${suggestionLabel(suggestion)}` : suggestion.name}
              </Txt>
              <Button label="제안 수락" onPress={() => void acceptSuggestion(note)} />
            </>
          ) : (
            <Txt variant="callout" tone="secondary">
              인박스에 있는 노트예요.
            </Txt>
          )}
          <Button label="다른 곳으로 이동" kind="plain" onPress={() => moveNoteScreen(note.id)} />
        </Card>
      ) : null}

      {note.summary ? (
        <>
          <Heading>요약</Heading>
          <Card>
            <Txt selectable>{note.summary}</Txt>
          </Card>
        </>
      ) : null}

      {note.highlights.length > 0 ? (
        <>
          <Heading>핵심</Heading>
          <Card>
            {note.highlights.map((highlight, index) => (
              <View key={index} style={styles.highlight}>
                <Txt tone="accent">•</Txt>
                <Txt selectable style={styles.fill}>
                  {highlight}
                </Txt>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      <Markdown source={bodyWithoutTitle(note.content, note.title)} origin={origin} openNote={openNote} />

      {note.url && source ? (
        <>
          <Heading>출처</Heading>
          <View style={styles.rows}>
            {source.type === "none" ? (
              <DetailRow icon="external" title={note.url} titleLines={2} />
            ) : (
              <DetailRow
                icon="external"
                title={note.url}
                titleLines={2}
                tone="accent"
                accessibilityRole="link"
                onPress={() => (source.type === "note" ? openNote(source.id) : openExternal(source.url))}
              />
            )}
          </View>
        </>
      ) : null}

      {links.length > 0 ? (
        <>
          <Heading>연결된 노트</Heading>
          <View style={styles.rows}>
            {links.map((link) => (
              <DetailRow
                key={`${link.direction}-${link.id}`}
                icon="link"
                title={link.title || "제목 없음"}
                subtitle={`${linkLabel(link.type)}${link.direction === "in" ? " · 이 노트를 가리켜요" : ""}`}
                chevron
                onPress={() => openNote(link.id)}
              />
            ))}
          </View>
        </>
      ) : null}
    </>
  );
}

/** The whole of one note, pushed on a narrow window or beside the list on a wide one. */
export function NotePane({ id, openNote }: { id: string; openNote: (id: string) => void }) {
  const theme = useTheme();
  const insets = usePaneInsets();
  const query = useNote(id);
  if (!query.data) {
    if (query.isError) {
      return toApiError(query.error).status === 404 ? (
        <Empty icon="note" title="노트를 찾을 수 없어요" message="삭제되었거나 접근할 수 없어요." action={{ label: "뒤로", onPress: () => router.back() }} />
      ) : (
        <Failed error={query.error} onRetry={() => void query.refetch()} />
      );
    }
    return <Loading />;
  }
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingLeft: insets.left + 20, paddingRight: insets.right + 20 }]}
      refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} tintColor={theme.secondary} />}
    >
      <Body detail={query.data} openNote={openNote} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 12, paddingBottom: 96, gap: 12 },
  header: { gap: 4 },
  card: { borderRadius: 20, padding: 16, gap: 10 },
  heading: { fontWeight: "600", marginTop: 8 },
  highlight: { flexDirection: "row", gap: 8 },
  fill: { flex: 1 },
  rows: { borderRadius: 20, overflow: "hidden" },
});
