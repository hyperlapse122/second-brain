import { Host, Picker } from "@expo/ui";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useWorkspaces } from "../data/query";
import { Txt } from "./text";
import { useTheme } from "./theme";

/**
 * A labelled system menu of the active workspaces. `none` is the choice that stands for no workspace, and what counts
 * while the chosen one is unavailable. The choice itself stays, so a workspace that comes back is used again.
 */
export function WorkspacePicker({ label, none, value, onChange }: { label: string; none: string; value: string | null; onChange: (slug: string | null) => void }) {
  const listed = useWorkspaces().data?.workspaces;
  const workspaces = listed?.filter((w) => w.status === "active") ?? [];
  // Android keeps its dynamic colors; a seed there would replace them.
  const tint = useTheme().accent;
  // Android's menu is a wide text field, and large text widens iOS's: beside either, a Korean word breaks apart.
  const large = useWindowDimensions().fontScale > 1.3;
  const stacked = large || Platform.OS === "android";
  const missing = value !== null && !workspaces.some((w) => w.slug === value);
  const unavailable = missing && listed !== undefined;
  const name = listed?.find((w) => w.slug === value)?.name ?? value;
  return (
    <View>
      <View style={[styles.row, stacked && styles.stacked]}>
        <Txt style={styles.label}>{label}</Txt>
        <Host matchContents style={stacked ? undefined : styles.picker} {...(Platform.OS === "ios" ? { seedColor: tint } : {})}>
          <Picker appearance="menu" selectedValue={value ?? ""} onValueChange={(slug) => onChange(slug || null)} accessibilityLabel={label}>
            <Picker.Item label={none} value="" />
            {workspaces.map((w) => (
              <Picker.Item key={w.id} label={w.name} value={w.slug} />
            ))}
            {missing ? <Picker.Item label={unavailable ? `${name} (사용할 수 없음)` : `${name}`} value={value} /> : null}
          </Picker>
        </Host>
      </View>
      {unavailable ? (
        <Txt variant="footnote" tone="secondary" style={styles.note}>
          지금은 쓸 수 없는 워크스페이스예요. 대신 ‘{none}’ 설정으로 동작해요.
        </Txt>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: 52 },
  stacked: { flexDirection: "column", alignItems: "flex-start", gap: 4 },
  label: { flexShrink: 1 },
  note: { paddingHorizontal: 16, paddingBottom: 12 },
  picker: { marginLeft: "auto" },
});
