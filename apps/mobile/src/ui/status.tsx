import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { toApiError, userMessage } from "../core/api-error";
import { Button } from "./button";
import type { SymbolName } from "./icons";
import { usePaneInsets } from "./insets";
import { SymbolIcon } from "./symbol";
import { Txt } from "./text";
import { useTheme } from "./theme";

/** A full-screen state. It scrolls, so large text is never cut and the large title can collapse. */
function Centered({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  const insets = usePaneInsets();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingLeft: insets.left + 24, paddingRight: insets.right + 24 }]}
    >
      {children}
    </ScrollView>
  );
}

export const Loading = () => {
  const theme = useTheme();
  return (
    <Centered>
      <ActivityIndicator size="large" color={theme.accent} accessibilityLabel="불러오는 중" />
    </Centered>
  );
};

interface Action {
  label: string;
  onPress: () => void;
}

export function Empty({ icon = "empty", title, message, action, secondary }: { icon?: SymbolName; title: string; message?: string; action?: Action; secondary?: Action }) {
  const theme = useTheme();
  return (
    <Centered>
      <View style={styles.group}>
        <SymbolIcon name={icon} size={40} color={theme.tertiary} />
        <Txt variant="headline" style={styles.center}>
          {title}
        </Txt>
        {message ? (
          <Txt variant="callout" tone="secondary" style={styles.center}>
            {message}
          </Txt>
        ) : null}
        {action ? <Button label={action.label} onPress={action.onPress} /> : null}
        {secondary ? <Button kind="plain" label={secondary.label} onPress={secondary.onPress} /> : null}
      </View>
    </Centered>
  );
}

export const Failed = ({ error, onRetry }: { error: unknown; onRetry: () => void }) => (
  <Empty icon="failed" title="불러오지 못했어요" message={userMessage(toApiError(error))} action={{ label: "다시 시도", onPress: onRetry }} />
);

const styles = StyleSheet.create({
  content: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingVertical: 32 },
  group: { alignItems: "center", gap: 12, maxWidth: 420 },
  center: { textAlign: "center" },
});
