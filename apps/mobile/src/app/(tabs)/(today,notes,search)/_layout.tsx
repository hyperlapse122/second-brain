import { Stack } from "expo-router";
import { Platform } from "react-native";
import { TabContext, type Tab } from "../../../ui/layout";
import { useTheme } from "../../../ui/theme";

export const unstable_settings = { anchor: "index", notes: { anchor: "notes" }, search: { anchor: "search" } };

export default function TabStack({ segment }: { segment: Tab }) {
  const theme = useTheme();
  const options =
    Platform.OS === "ios"
      ? { headerLargeTitle: true, headerTransparent: true, headerShadowVisible: false, headerLargeTitleShadowVisible: false, headerBackButtonDisplayMode: "minimal" as const }
      : { headerStyle: { backgroundColor: theme.background as string }, headerTintColor: theme.text as string, headerShadowVisible: false };
  return (
    <TabContext value={segment}>
      <Stack screenOptions={options} />
    </TabContext>
  );
}
