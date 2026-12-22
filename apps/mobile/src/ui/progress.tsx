import { Host } from "@expo/ui";
import { ProgressView } from "@expo/ui/swift-ui";
import { accessibilityLabel, controlSize } from "@expo/ui/swift-ui/modifiers";

export function Progress() {
  return <Host matchContents><ProgressView modifiers={[controlSize("large"), accessibilityLabel("불러오는 중")]} /></Host>;
}
