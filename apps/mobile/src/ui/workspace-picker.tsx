import { Column, Picker, Text } from "@expo/ui";
import { useWorkspaces } from "../data/query";
import { useTheme } from "./theme";

/** A deleted or archived choice is retained so it can be used again if it becomes active. */
export function WorkspacePicker({ label, none, value, onChange }: { label: string; none: string; value: string | null; onChange: (slug: string | null) => void }) {
  const listed = useWorkspaces().data?.workspaces;
  const workspaces = listed?.filter((w) => w.status === "active") ?? [];
  const { secondary } = useTheme();
  const missing = value !== null && !workspaces.some((w) => w.slug === value);
  const unavailable = missing && listed !== undefined;
  const name = listed?.find((w) => w.slug === value)?.name ?? value;
  return (
    <Column spacing={6} style={{ width: "100%", padding: 12 }}>
      <Text>{label}</Text>
      <Picker appearance="menu" selectedValue={value ?? ""} onValueChange={(slug) => onChange(slug || null)} accessibilityLabel={label}>
        <Picker.Item label={none} value="" />
        {workspaces.map((w) => (
          <Picker.Item key={w.id} label={w.name} value={w.slug} />
        ))}
        {missing ? <Picker.Item label={unavailable ? `${name} (사용할 수 없음)` : `${name}`} value={value} /> : null}
      </Picker>
      {unavailable ? <Text textStyle={{ color: secondary }}>{`지금은 쓸 수 없는 워크스페이스예요. 대신 ‘${none}’ 설정으로 동작해요.`}</Text> : null}
    </Column>
  );
}
