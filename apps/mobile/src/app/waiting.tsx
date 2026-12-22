import { RNHostView } from "@expo/ui";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { router, Stack, useCanGoBack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet } from "react-native";
import { formatSize, fullDate } from "../core/format";
import type { OutboxItem } from "../core/outbox";
import { isForServer, outboxStatus } from "../core/outbox-status";
import { outboxStore, remove, retry } from "../data/outbox";
import { sessionStore } from "../data/session";
import { useStore } from "../data/store";
import { GroupedList, type Section } from "../ui/grouped";
import { barIcons } from "../ui/icons";
import { outboxTitle, type WaitingRow } from "../ui/outbox-row";
import { Row } from "../ui/row";
import { Empty } from "../ui/status";
import { Txt } from "../ui/text";

function WaitingItem({ item, onRemove }: { item: OutboxItem; onRemove: () => void }) {
  const session = useStore(sessionStore);
  const signedInTo = session.status === "signedIn" ? session.origin : null;
  const [copied, setCopied] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { body, state } = item;
  const text = body.content;
  const copy = async () => {
    await Clipboard.setStringAsync(text ?? "");
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    AccessibilityInfo.announceForAccessibility("복사했어요");
    setCopied(true);
  };

  const about = [fullDate(Date.parse(item.at)), body.type === "file" ? formatSize(body.size) : ""].filter(Boolean).join(" · ");
  const actions: WaitingRow[] = [];
  if (text) actions.push({ key: "copy", render: () => <Row title={copied ? "복사했어요" : "내용 복사"} tone="accent" onPress={() => void copy()} /> });
  if (isForServer(item, signedInTo)) actions.push({ key: "retry", render: () => <Row title="다시 시도" tone="accent" onPress={() => retry(item.key)} /> });
  if (state.kind === "failed" && state.workspaceRefused && isForServer(item, signedInTo)) {
    actions.push({ key: "default", render: () => <Row title="기본 워크스페이스로 보내기" tone="accent" onPress={() => retry(item.key, "retryInDefault")} /> });
  }
  actions.push({ key: "remove", render: () => <Row title="지우기" tone="destructive" onPress={() => setConfirmRemove(true)} /> });

  const sections: Section<WaitingRow>[] = [
    {
      key: "state",
      data: [
        {
          key: "state",
          render: () => <Row icon={state.kind === "failed" ? "failed" : "waiting"} title={outboxTitle(item)} subtitle={outboxStatus(item, signedInTo)} detail={about} />,
        },
      ],
    },
    ...(text
      ? [
          {
            key: "text",
            title: "내용",
            data: [
              {
                key: "text",
                render: () => (
                  <RNHostView matchContents={{ vertical: true }}>
                    <Txt selectable style={styles.text}>{text}</Txt>
                  </RNHostView>
                ),
              },
            ],
          },
        ]
      : []),
    { key: "actions", data: actions },
  ];
  return (
    <GroupedList
      sections={sections}
      keyExtractor={(row) => row.key}
      renderRow={(row) => row.render()}
      confirmation={confirmRemove ? {
        title: "이 항목을 지울까요?",
        message: "서버에 아직 저장되지 않았어요. 지우면 되돌릴 수 없어요.",
        cancelLabel: "취소",
        confirmLabel: "지우기",
        confirm: () => {
          onRemove();
          router.back();
          remove(item.key);
        },
      } : null}
      onDismissConfirmation={() => setConfirmRemove(false)}
    />
  );
}

/** One item the server does not have yet: read it, copy it, send it, or delete it. */
export default function Waiting() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const item = useStore(outboxStore).find((candidate) => candidate.key === id);
  const signedIn = useStore(sessionStore).status === "signedIn";
  const canGoBack = useCanGoBack();
  const [removed, setRemoved] = useState(false);
  // A session that ends takes the screens below this one away, and with them the way out.
  useEffect(() => {
    if (!canGoBack) router.replace(signedIn ? "/" : "/sign-in");
  }, [canGoBack, signedIn]);
  return (
    <>
      {/* Android already has a back arrow on the bar. */}
      {Platform.OS === "ios" ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={barIcons.close} onPress={() => router.back()}>
            닫기
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      {item ? <WaitingItem item={item} onRemove={() => setRemoved(true)} /> : removed ? null : <Empty icon="taskDone" title="보냈어요" message="이제 서버에 있어요." />}
    </>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: 16, paddingVertical: 12 },
});
