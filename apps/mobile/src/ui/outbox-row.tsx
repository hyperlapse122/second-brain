import { Alert } from "react-native";
import { formatRelative, formatSize, plainPreview } from "../core/format";
import type { OutboxItem } from "../core/outbox";
import { outboxStatus } from "../core/outbox-status";
import { remove, retry } from "../data/outbox";
import { useStore } from "../data/store";
import { sessionStore } from "../data/session";
import { Row } from "./row";

const titleOf = ({ body }: OutboxItem) => (body.type === "file" ? body.name : body.title || plainPreview(body.content).slice(0, 80));

/** Something recorded on this device that the server does not have yet. */
export function OutboxRow({ item }: { item: OutboxItem }) {
  const session = useStore(sessionStore);
  const status = outboxStatus(item, session.status === "signedIn" ? session.origin : null);
  const failed = item.state.kind === "failed";
  const detail = [status, formatRelative(Date.parse(item.at), Date.now()), item.body.type === "file" ? formatSize(item.body.size) : ""];
  const confirmRemove = () =>
    Alert.alert("이 항목을 지울까요?", "서버에 아직 저장되지 않았어요. 지우면 되돌릴 수 없어요.", [
      { text: "취소", style: "cancel" },
      { text: "지우기", style: "destructive", onPress: () => remove(item.key) },
    ]);
  return (
    <Row
      icon={failed ? "failed" : "waiting"}
      title={titleOf(item)}
      titleLines={2}
      subtitle={detail.filter(Boolean).join(" · ")}
      accessibilityHint="눌러서 다시 시도하거나 지워요"
      onPress={() =>
        Alert.alert(titleOf(item), status, [
          { text: "다시 시도", onPress: () => retry(item.key) },
          { text: "지우기", style: "destructive", onPress: confirmRemove },
          { text: "닫기", style: "cancel" },
        ])
      }
    />
  );
}
