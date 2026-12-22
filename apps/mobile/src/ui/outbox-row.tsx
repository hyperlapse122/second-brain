import { router } from "expo-router";
import type { ReactNode } from "react";
import { Alert } from "react-native";
import { formatRelative, formatSize, plainPreview } from "../core/format";
import type { OutboxItem } from "../core/outbox";
import { outboxStatus } from "../core/outbox-status";
import type { ImportProblem } from "../core/share-import";
import { outboxStore } from "../data/outbox";
import { sessionStore } from "../data/session";
import { importProblems, removeShare } from "../data/shares";
import { useStore } from "../data/store";
import { sync } from "../data/sync";
import { Row } from "./row";

export const outboxTitle = ({ body }: OutboxItem) => (body.type === "file" ? body.name : body.title || plainPreview(body.content).slice(0, 80));

/** A shared item that has not even reached the outbox. */
function ImportProblemRow({ problem }: { problem: ImportProblem }) {
  return (
    <Row
      icon="failed"
      title="공유한 항목 하나를 가져오지 못했어요"
      subtitle={problem.message}
      accessibilityHint="눌러서 다시 시도하거나 지워요"
      onPress={() =>
        Alert.alert("공유한 항목 하나를 가져오지 못했어요", problem.message, [
          { text: "다시 시도", onPress: () => void sync().catch(() => {}) },
          { text: "지우기", style: "destructive", onPress: () => removeShare(problem.name) },
          { text: "닫기", style: "cancel" },
        ])
      }
    />
  );
}

/** Something recorded on this device that the server does not have yet. */
function OutboxRow({ item }: { item: OutboxItem }) {
  const session = useStore(sessionStore);
  const status = outboxStatus(item, session.status === "signedIn" ? session.origin : null);
  const failed = item.state.kind === "failed";
  const detail = [status, formatRelative(Date.parse(item.at), Date.now()), item.body.type === "file" ? formatSize(item.body.size) : ""];
  return (
    <Row
      icon={failed ? "failed" : "waiting"}
      title={outboxTitle(item)}
      titleLines={2}
      subtitle={detail.filter(Boolean).join(" · ")}
      chevron
      onPress={() => router.push({ pathname: "/waiting", params: { id: item.key } })}
    />
  );
}

export interface WaitingRow {
  key: string;
  render: () => ReactNode;
}

/** The rows of 보내기 대기: everything on this device that the server does not have. */
export function useWaitingRows(): WaitingRow[] {
  const problems = useStore(importProblems);
  const items = useStore(outboxStore);
  return [
    ...problems.map((problem) => ({ key: problem.name, render: () => <ImportProblemRow problem={problem} /> })),
    ...items.map((item) => ({ key: item.key, render: () => <OutboxRow item={item} /> })),
  ];
}
