import { Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Txt } from "./text";
import { useTheme } from "./theme";

export function Button({
  label,
  onPress,
  kind = "filled",
  disabled = false,
  style,
}: {
  label: string;
  onPress: () => void;
  kind?: "filled" | "plain" | "destructive";
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const filled = kind === "filled";
  return (
    <View style={[styles.clip, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        android_ripple={{ color: theme.ripple }}
        style={({ pressed }) => [styles.button, filled && { backgroundColor: theme.accent }, (disabled || (pressed && Platform.OS === "ios")) && styles.dim]}
      >
        <Txt variant="headline" style={[styles.label, { color: filled ? theme.onAccent : kind === "destructive" ? theme.destructive : theme.accent }]}>
          {label}
        </Txt>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { borderRadius: 999, overflow: "hidden" },
  button: { minHeight: 48, paddingHorizontal: 22, paddingVertical: 12, alignItems: "center", justifyContent: "center", borderRadius: 999 },
  label: { textAlign: "center" },
  dim: { opacity: 0.5 },
});
