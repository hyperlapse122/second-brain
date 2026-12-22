import { FieldGroup, Host, TextInput } from "@expo/ui";
import * as Haptics from "expo-haptics";
import { router, Stack, usePreventRemove } from "expo-router";
import { useState } from "react";
import { Keyboard } from "react-native";
import { enqueueNote } from "../data/outbox";
import { prefsStore, setPrefs } from "../data/prefs";
import { usable } from "../data/session";
import { useStore } from "../data/store";
import { Confirmation } from "../ui/confirmation";
import type { ConfirmationPrompt } from "../ui/confirmation.types";
import { barIcons } from "../ui/icons";
import { usePaneInsets } from "../ui/insets";
import { WorkspacePicker } from "../ui/workspace-picker";

export default function Capture() {
  const insets = usePaneInsets();
  const { captureWorkspace } = useStore(prefsStore);
  const [content, setContent] = useState("");
  const ready = content.trim().length > 0;

  const [prompt, setPrompt] = useState<ConfirmationPrompt | null>(null);
  const allowLeaving = usePreventRemove(ready, ({ repeat }) =>
    setPrompt({
      title: "쓰던 내용을 지울까요?",
      message: "아직 저장하지 않았어요.",
      cancelLabel: "계속 쓰기",
      confirmLabel: "지우기",
      confirm: () => {
        Keyboard.dismiss();
        setContent("");
        repeat();
      },
    }),
  );

  const save = () => {
    // Committed to the outbox before the sheet closes; sending happens on its own.
    enqueueNote({ content: content.trim(), workspace: usable(captureWorkspace) });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setContent("");
    Keyboard.dismiss();
    allowLeaving();
    router.back();
  };

  return (
    <>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon={barIcons.close} onPress={() => router.back()}>
          취소
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon={barIcons.done} variant="done" disabled={!ready} onPress={save}>
          저장
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Host style={{ flex: 1, marginLeft: insets.left, marginRight: insets.right }}>
        <Confirmation prompt={prompt} onDismiss={() => setPrompt(null)}>
          <FieldGroup>
            <FieldGroup.Section>
              <TextInput
                accessibilityLabel="노트 내용"
                onChangeText={setContent}
                placeholder="무엇을 기록할까요?"
                multiline
                autoFocus
                numberOfLines={7}
                style={{ padding: 12, width: "100%" }}
              />
            </FieldGroup.Section>
            <FieldGroup.Section>
              <WorkspacePicker label="워크스페이스" none="기본" value={captureWorkspace} onChange={(slug) => setPrefs({ captureWorkspace: slug })} />
            </FieldGroup.Section>
          </FieldGroup>
        </Confirmation>
      </Host>
    </>
  );
}
