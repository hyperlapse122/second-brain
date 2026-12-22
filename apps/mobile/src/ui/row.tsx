import type { ComponentRef, ReactNode, Ref } from "react";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View, type PressableProps } from "react-native";
import type { SymbolName } from "./icons";
import { SymbolIcon } from "./symbol";
import { Txt } from "./text";
import { useTheme } from "./theme";

export interface RowProps extends Omit<PressableProps, "children" | "style"> {
  ref?: Ref<ComponentRef<typeof View>>;
  title: string;
  subtitle?: string | undefined;
  /** Short facts under the subtitle. They are never cut. */
  detail?: string | undefined;
  icon?: SymbolName;
  /** Shown at the end: a count or a setting. */
  value?: string | undefined;
  /** Shown before the text, with its own press target, as a task's checkbox. */
  leading?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
  selected?: boolean | undefined;
  tone?: "text" | "accent" | "destructive";
  titleLines?: number;
}

export function Row({ ref, title, subtitle, detail, icon, value, leading, trailing, chevron, selected, tone = "text", titleLines = 3, ...props }: RowProps) {
  const theme = useTheme();
  const pressable = !!(props.onPress || props.onLongPress);
  // Larger text fits fewer words on a line, so it gets more lines.
  const growth = Math.max(useWindowDimensions().fontScale, 1);
  const lines = (atDefaultSize: number) => Math.round(atDefaultSize * growth);
  return (
    <View style={[styles.row, selected && { backgroundColor: theme.fill }]}>
      {leading}
      <Pressable
        ref={ref}
        accessibilityRole={pressable ? "button" : undefined}
        accessibilityState={selected === undefined ? undefined : { selected }}
        android_ripple={pressable ? { color: theme.ripple } : undefined}
        {...props}
        style={({ pressed }) => [styles.body, !!leading && styles.afterLeading, pressed && pressable && Platform.OS === "ios" && { backgroundColor: theme.fill }]}
      >
        {icon ? <SymbolIcon name={icon} /> : null}
        <View style={styles.text}>
          <Txt tone={tone} numberOfLines={lines(titleLines)}>
            {title}
          </Txt>
          {subtitle ? (
            <Txt variant="footnote" tone="secondary" numberOfLines={lines(3)}>
              {subtitle}
            </Txt>
          ) : null}
          {detail ? (
            <Txt variant="footnote" tone="secondary">
              {detail}
            </Txt>
          ) : null}
        </View>
        {value ? (
          <Txt tone="secondary" style={styles.value}>
            {value}
          </Txt>
        ) : null}
        {chevron && Platform.OS === "ios" ? <SymbolIcon name="chevron" size={13} color={theme.tertiary} /> : null}
      </Pressable>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "stretch" },
  body: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 11, minHeight: Platform.OS === "ios" ? 52 : 56 },
  afterLeading: { paddingLeft: 4 },
  text: { flex: 1, gap: 2 },
  value: { flexShrink: 1, textAlign: "right" },
});
