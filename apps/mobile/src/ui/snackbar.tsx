import { useEffect } from "react";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "../data/store";
import { hideToast, toastStore } from "../data/toast";
import { Txt } from "./text";
import { useTheme } from "./theme";

// Above the tab bar, and on Android above the floating button too, so neither is covered.
const LIFT = Platform.OS === "android" ? 162 : 92;

/** A short message above the tab bar, with at most one action such as undo. */
export function Snackbar() {
  const toast = useStore(toastStore);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!toast) return;
    AccessibilityInfo.announceForAccessibility(toast.action ? `${toast.message}. ${toast.action.label} 버튼이 있어요` : toast.message);
    // Long enough to reach the button with VoiceOver or TalkBack.
    const timer = setTimeout(hideToast, toast.action ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <View style={[styles.holder, { bottom: insets.bottom + LIFT, left: insets.left + 16, right: insets.right + 16 }]} pointerEvents="box-none">
      <View style={[styles.bar, { backgroundColor: theme.surface, borderColor: theme.separator }]}>
        <Txt variant="callout" style={styles.message}>
          {toast.message}
        </Txt>
        {toast.action ? (
          <Pressable
            accessibilityRole="button"
            style={styles.action}
            onPress={() => {
              hideToast();
              toast.action!.run();
            }}
          >
            <Txt variant="headline" tone="accent">
              {toast.action.label}
            </Txt>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  holder: { position: "absolute", alignItems: "center" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    maxWidth: 520,
    alignSelf: "stretch",
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 6,
    elevation: 6,
    boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
  },
  message: { flex: 1, paddingVertical: 8 },
  action: { minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: "center" },
});
