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
  // Android's menu is a wide text field, and large text widens iOS's: beside either, a Korean word breaks apart.
  const large = useWindowDimensions().fontScale > 1.3;
  const stacked = large || Platform.OS === "android";
  const current = value && workspaces.some((w) => w.slug === value) ? value : "";
  return (
    <View style={[styles.row, stacked && styles.stacked]}>
      <Txt style={styles.label}>{label}</Txt>
      <Host matchContents style={stacked ? undefined : styles.picker} {...(Platform.OS === "ios" ? { seedColor: tint } : {})}>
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
