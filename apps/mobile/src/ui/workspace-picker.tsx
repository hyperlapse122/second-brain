import { Host, Picker } from "@expo/ui";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useWorkspaces } from "../data/query";
import { Txt } from "./text";
import { useTheme } from "./theme";

/** A labelled system menu of the active workspaces. `none` is the choice that stands for no workspace. */
export function WorkspacePicker({ label, none, value, onChange }: { label: string; none: string; value: string | null; onChange: (slug: string | null) => void }) {
  const workspaces = useWorkspaces().data?.workspaces.filter((w) => w.status === "active") ?? [];
  // Android keeps its dynamic colors; a seed there would replace them.
  const tint = useTheme().accent;
  // Beside large text the menu leaves the label too narrow for a Korean word.
  const stacked = useWindowDimensions().fontScale > 1.3;
  const current = value && workspaces.some((w) => w.slug === value) ? value : "";
  return (
    <View style={[styles.row, stacked && styles.stacked]}>
      <Txt style={styles.label}>{label}</Txt>
      <Host matchContents style={styles.picker} {...(Platform.OS === "ios" ? { seedColor: tint } : {})}>
        <Picker appearance="menu" selectedValue={current} onValueChange={(slug) => onChange(slug || null)} accessibilityLabel={label}>
          <Picker.Item label={none} value="" />
          {workspaces.map((w) => (
            <Picker.Item key={w.id} label={w.name} value={w.slug} />
          ))}
        </Picker>
      </Host>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: 52 },
  stacked: { flexDirection: "column", alignItems: "flex-start", gap: 4 },
  label: { flexShrink: 1 },
  picker: { marginLeft: "auto" },
});
