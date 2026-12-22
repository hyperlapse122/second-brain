import { router, Stack } from "expo-router";
import { useState } from "react";
import { Platform } from "react-native";
import { serverName } from "../core/outbox-status";
import { prefsStore, setPrefs } from "../data/prefs";
import { useCanWrite } from "../data/query";
import { sessionStore, setShareWorkspace, signOut as signOutHere } from "../data/session";
import { useStore } from "../data/store";
import type { ConfirmationPrompt } from "../ui/confirmation.types";
import { GroupedList, type Section } from "../ui/grouped";
import { barIcons } from "../ui/icons";
import { useWaitingRows, type WaitingRow } from "../ui/outbox-row";
import { Row } from "../ui/row";
import { WorkspacePicker } from "../ui/workspace-picker";

const signOut: ConfirmationPrompt = {
  title: "로그아웃할까요?",
  message: "이 기기에 저장해 둔 읽기 자료를 지워요. 아직 보내지 못한 항목은 남아요.",
  cancelLabel: "취소",
  confirmLabel: "로그아웃",
  confirm: () => void signOutHere(),
};

export default function Settings() {
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const session = useStore(sessionStore);
  const { shareWorkspace, filterWorkspace } = useStore(prefsStore);
  const canWrite = useCanWrite();
  const waiting = useWaitingRows();
  const origin = session.status === "signedIn" ? session.origin : "";

  const sections: Section<WaitingRow>[] = [
    { key: "account", title: "계정", data: [{ key: "server", render: () => <Row title="서버" subtitle={serverName(origin)} /> }] },
    {
      key: "view",
      title: "보기",
      data: [
        {
          key: "filter",
          render: () => <WorkspacePicker label="볼 워크스페이스" none="전체" value={filterWorkspace} onChange={(slug) => setPrefs({ filterWorkspace: slug })} />,
        },
      ],
    },
    ...(canWrite
      ? [
          {
            key: "share",
            title: "공유",
            footer:
              "다른 앱에서 공유한 내용은 바로 이 워크스페이스의 인박스에 저장해요. 파일은 서버가 읽어낸 글만 남고, 파일 자체는 보관하지 않아요. 바로 보내지 못하면 다음에 앱을 열 때 보내요.",
            data: [
              {
                key: "share-workspace",
                render: () => (
                  <WorkspacePicker label="공유한 내용을 저장할 워크스페이스" none="기본" value={shareWorkspace} onChange={(slug) => void setShareWorkspace(slug)} />
                ),
              },
            ],
          },
        ]
      : []),
    {
      key: "outbox",
      title: "보내기 대기",
      data: waiting.length
        ? waiting
        : [{ key: "none", render: () => <Row title="대기 중인 항목이 없어요" tone="text" /> }],
    },
    { key: "sign-out", data: [{ key: "sign-out", render: () => <Row title="로그아웃" tone="destructive" onPress={() => setConfirmSignOut(true)} /> }] },
  ];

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
      <GroupedList sections={sections} keyExtractor={(item) => item.key} renderRow={(item) => item.render()} confirmation={confirmSignOut ? signOut : null} onDismissConfirmation={() => setConfirmSignOut(false)} />
    </>
  );
}
