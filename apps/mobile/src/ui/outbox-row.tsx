import { Alert } from "react-native";
import { formatRelative, formatSize, plainPreview } from "../core/format";
import type { OutboxItem } from "../core/outbox";
import { remove, retry } from "../data/outbox";
import { useStore } from "../data/store";
import { sessionStore } from "../data/session";
import { Row } from "./row";

const titleOf = ({ body }: OutboxItem) => (body.type === "file" ? body.name : body.title || plainPreview(body.content).slice(0, 80));

function stateOf(item: OutboxItem, signedIn: boolean): string {
  if (item.state.kind === "failed") return item.state.message;
  if (item.state.kind === "sending") return "보내는 중이에요";
  return signedIn ? "보내기를 기다려요" : "로그인하면 보내요";
}

/** Something recorded on this device that the server does not have yet. */
export function OutboxRow({ item }: { item: OutboxItem }) {
  const signedIn = useStore(sessionStore).status === "signedIn";
  const failed = item.state.kind === "failed";
  const detail = [stateOf(item, signedIn), formatRelative(Date.parse(item.at), Date.now()), item.body.type === "file" ? formatSize(item.body.size) : ""];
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
        Alert.alert(titleOf(item), stateOf(item, signedIn), [
          { text: "다시 시도", onPress: () => retry(item.key) },
          { text: "지우기", style: "destructive", onPress: confirmRemove },
          { text: "닫기", style: "cancel" },
        ])
      }
    />
  );
}
