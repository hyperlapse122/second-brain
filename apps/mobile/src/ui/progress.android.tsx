import { Host } from "@expo/ui";
import { LoadingIndicator } from "@expo/ui/jetpack-compose";
import { semantics } from "@expo/ui/jetpack-compose/modifiers";

export function Progress() {
  return <Host matchContents><LoadingIndicator modifiers={[semantics({ contentDescription: "불러오는 중" })]} /></Host>;
}
