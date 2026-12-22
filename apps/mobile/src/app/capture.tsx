import * as Haptics from "expo-haptics";
import { router, Stack, usePreventRemove } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { enqueueNote } from "../data/outbox";
import { prefsStore, setPrefs } from "../data/prefs";
import { usable } from "../data/session";
import { useStore } from "../data/store";
import { barIcons } from "../ui/icons";
import { usePaneInsets } from "../ui/insets";
import { typography } from "../ui/text";
import { useTheme } from "../ui/theme";
import { WorkspacePicker } from "../ui/workspace-picker";

export default function Capture() {
  const theme = useTheme();
  const insets = usePaneInsets();
  const { captureWorkspace } = useStore(prefsStore);
  const [content, setContent] = useState("");
  const ready = content.trim().length > 0;

  const allowLeaving = usePreventRemove(ready, ({ repeat }) =>
    Alert.alert("쓰던 내용을 지울까요?", "아직 저장하지 않았어요.", [
      { text: "계속 쓰기", style: "cancel" },
      {
        text: "지우기",
        style: "destructive",
        onPress: () => {
          setContent("");
          repeat();
        },
      },
    ]),
  );

  const save = () => {
    // Committed to the outbox before the sheet closes; sending happens on its own.
    enqueueNote({ content: content.trim(), workspace: usable(captureWorkspace) });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setContent("");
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
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.background }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingLeft: insets.left + 16, paddingRight: insets.right + 16, paddingBottom: insets.bottom + 16 }]}
      >
        <TextInput
          accessibilityLabel="노트 내용"
          value={content}
          onChangeText={setContent}
          placeholder="무엇을 기록할까요?"
          placeholderTextColor={theme.tertiary}
          multiline
          autoFocus
          textAlignVertical="top"
          style={[typography.body, styles.input, { color: theme.text, backgroundColor: theme.surface }]}
        />
        <View style={[styles.card, { backgroundColor: theme.surface }]}>
          <WorkspacePicker label="워크스페이스" none="기본" value={captureWorkspace} onChange={(slug) => setPrefs({ captureWorkspace: slug })} />
        </View>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 16, gap: 16 },
  input: { borderRadius: 20, padding: 16, minHeight: 200 },
  card: { borderRadius: 20 },
});
