import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import type { SymbolName } from "./icons";
import { SymbolIcon } from "./symbol";
import { Txt } from "./text";
import { useTheme } from "./theme";

export function DetailRow({ title, subtitle, icon, chevron, tone = "text", titleLines = 3, accessibilityRole, onPress }: {
  title: string;
  subtitle?: string;
  icon: SymbolName;
  chevron?: boolean;
  tone?: "text" | "accent";
  titleLines?: number;
  accessibilityRole?: "link";
  onPress?: () => void;
}) {
  const theme = useTheme();
  const scale = Math.max(useWindowDimensions().fontScale, 1);
  return (
    <Pressable
      accessibilityRole={accessibilityRole ?? (onPress ? "button" : undefined)}
      onPress={onPress}
      android_ripple={onPress ? { color: theme.ripple } : undefined}
      style={({ pressed }) => [styles.row, pressed && !!onPress && Platform.OS === "ios" && { backgroundColor: theme.fill }]}
    >
      <SymbolIcon name={icon} />
      <View style={styles.text}>
        <Txt tone={tone} numberOfLines={Math.ceil(titleLines * scale)}>{title}</Txt>
        {subtitle ? <Txt variant="footnote" tone="secondary" numberOfLines={Math.ceil(3 * scale)}>{subtitle}</Txt> : null}
      </View>
      {chevron && Platform.OS === "ios" ? <SymbolIcon name="chevron" size={13} color={theme.tertiary} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 11, minHeight: Platform.OS === "ios" ? 52 : 56 },
  text: { flex: 1, gap: 2 },
});
