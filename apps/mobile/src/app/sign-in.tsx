import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { toApiError, userMessage } from "../core/api-error";
import { parseServerOrigin } from "../core/origin";
import { signIn } from "../data/auth";
import { ALLOW_LOCAL_HTTP, DEFAULT_ORIGIN } from "../data/config";
import { outboxStore } from "../data/outbox";
import { prefsStore } from "../data/prefs";
import { useStore } from "../data/store";
import { Button } from "../ui/button";
import { usePaneInsets } from "../ui/insets";
import { Txt, typography } from "../ui/text";
import { useTheme } from "../ui/theme";

const ORIGIN_ERRORS = { empty: "서버 주소를 입력해 주세요.", invalid: "서버 주소를 다시 확인해 주세요.", insecure: "https 주소만 쓸 수 있어요." };

export default function SignIn() {
  const theme = useTheme();
  const insets = usePaneInsets();
  const waiting = useStore(outboxStore).length;
  const [server, setServer] = useState(() => prefsStore.get().lastOrigin ?? DEFAULT_ORIGIN);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const parsed = parseServerOrigin(server, { allowLocalHttp: ALLOW_LOCAL_HTTP });
    if (!parsed.ok) return setError(ORIGIN_ERRORS[parsed.reason]);
    setError(null);
    setBusy(true);
    try {
      await signIn(parsed.origin);
    } catch (cause) {
      setError(userMessage(toApiError(cause)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior="padding">
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, paddingLeft: insets.left + 24, paddingRight: insets.right + 24 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.form}>
          <Txt variant="title" accessibilityRole="header">
            Second Brain
          </Txt>
          <Txt tone="secondary">내 서버에 로그인하면 노트를 읽고, 다른 앱에서 공유해 기록할 수 있어요.</Txt>
          {waiting > 0 ? <Txt tone="accent">{`로그인하면 저장해 둔 ${waiting}개를 보내요.`}</Txt> : null}
          <Txt variant="footnote" tone="secondary">
            서버 주소
          </Txt>
          <TextInput
            accessibilityLabel="서버 주소"
            value={server}
            onChangeText={setServer}
            placeholder="brain.example.com"
            placeholderTextColor={theme.tertiary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType={Platform.OS === "ios" ? "url" : "default"}
            inputMode="url"
            textContentType="URL"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
            style={[typography.body, styles.input, { color: theme.text, backgroundColor: theme.surface }]}
          />
          {error ? (
            <Txt variant="callout" tone="destructive" accessibilityLiveRegion="polite">
              {error}
            </Txt>
          ) : null}
          {busy ? <ActivityIndicator color={theme.accent} accessibilityLabel="로그인하는 중" /> : null}
          <Button label="로그인" onPress={() => void submit()} disabled={busy} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  form: { alignSelf: "stretch", width: "100%", maxWidth: 440, marginHorizontal: "auto", gap: 12 },
  input: { borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, minHeight: 48, lineHeight: undefined },
});
