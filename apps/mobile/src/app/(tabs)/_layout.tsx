import { NativeTabs } from "expo-router/native-tabs";
import { Platform } from "react-native";
import { useTheme } from "../../ui/theme";

// Signing in opens the tabs with no URL to go by, and by name the notes tab would come first.
export const unstable_settings = { anchor: "(today)" };

export default function TabLayout() {
  const theme = useTheme();
  // Android takes the Material colours; iOS keeps the system's bar and only gets the accent.
  const colors = Platform.OS === "android" ? { backgroundColor: theme.surface, indicatorColor: theme.fill, rippleColor: theme.ripple } : {};
  return (
    <NativeTabs tintColor={theme.accent} {...colors}>
      <NativeTabs.Trigger name="(today)">
        <NativeTabs.Trigger.Label>오늘</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: "sun.max", selected: "sun.max.fill" }} md="today" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(notes)">
        <NativeTabs.Trigger.Label>노트</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="note.text" md="notes" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)" role="search">
        <NativeTabs.Trigger.Label>검색</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="magnifyingglass" md="search" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
