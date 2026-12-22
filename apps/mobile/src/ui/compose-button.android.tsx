import { Host } from "@expo/ui";
import { FloatingActionButton, Icon } from "@expo/ui/jetpack-compose";
import add from "@expo/material-symbols/add.xml";
import { router } from "expo-router";
import { useCanWrite } from "../data/query";
import { usePaneInsets } from "./insets";

export function ComposeButton() {
  const canWrite = useCanWrite();
  const insets = usePaneInsets();
  if (!canWrite) return null;
  return (
    <Host matchContents style={{ position: "absolute", bottom: 16, right: insets.right + 16 }}>
      <FloatingActionButton onClick={() => router.push("/capture")}>
        <FloatingActionButton.Icon><Icon source={add} contentDescription="새 노트" /></FloatingActionButton.Icon>
      </FloatingActionButton>
    </Host>
  );
}
