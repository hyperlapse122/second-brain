import { Host, Picker } from "@expo/ui";
import { StyleSheet, View } from "react-native";
import { useWorkspaces } from "../data/query";
import { Txt } from "./text";

/** A labelled system menu of the active workspaces. `none` is the choice that stands for no workspace. */
export function WorkspacePicker({ label, none, value, onChange }: { label: string; none: string; value: string | null; onChange: (slug: string | null) => void }) {
  const workspaces = useWorkspaces().data?.workspaces.filter((w) => w.status === "active") ?? [];
  const current = value && workspaces.some((w) => w.slug === value) ? value : "";
  return (
    <View style={styles.row}>
      <Txt style={styles.label}>{label}</Txt>
      <Host matchContents style={styles.picker}>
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
  // At large text sizes the menu wraps under its label instead of squeezing it.
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, paddingHorizontal: 16, paddingVertical: 8, minHeight: 52 },
  label: { flexGrow: 1, flexShrink: 1 },
  picker: { marginLeft: "auto" },
});
