import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { DarkTheme, DefaultTheme, SplashScreen, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Platform, useColorScheme } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { openApp, startLifecycle } from "../data/lifecycle";
import { CACHE_AGE, persister, queryClient } from "../data/query";
import { sessionStore, signOut } from "../data/session";
import { useStore } from "../data/store";
import { Snackbar } from "../ui/snackbar";
import { Empty } from "../ui/status";
import { useTheme } from "../ui/theme";

void SplashScreen.preventAutoHideAsync();

/** Coming back to the app tries again too. */
const SessionUnreadable = () => (
  <Empty
    icon="failed"
    title="로그인 정보를 읽지 못했어요"
    message="잠시 뒤 다시 시도해 주세요. 계속 안 되면 다시 로그인해 주세요. 보내지 못한 항목은 그대로 남아 있어요."
    action={{ label: "다시 시도", onPress: () => void openApp() }}
    secondary={{ label: "다시 로그인", onPress: () => void signOut() }}
  />
);

export default function RootLayout() {
  useEffect(() => startLifecycle(), []);
  const session = useStore(sessionStore);
  const theme = useTheme();
  const dark = useColorScheme() === "dark";

  useEffect(() => {
    if (session.status !== "loading") SplashScreen.hide();
  }, [session.status]);

  if (session.status === "loading") return null;
  const signedIn = session.status === "signedIn";
  const base = dark ? DarkTheme : DefaultTheme;
  const navigation = { ...base, colors: { ...base.colors, primary: theme.accent as string, background: theme.background as string, card: theme.background as string, text: theme.text as string } };
  const modal = {
    headerShown: true,
    presentation: "modal" as const,
    ...(Platform.OS === "android" ? { headerStyle: { backgroundColor: theme.background as string }, headerTintColor: theme.text as string, headerShadowVisible: false } : {}),
  };

  // Outside the saved notes: whose they are is not known yet, and mounting their provider would drop them.
  if (session.status === "unreadable") {
    return (
      <SafeAreaProvider>
        <ThemeProvider value={navigation}>
          <SessionUnreadable />
          <StatusBar style="auto" />
        </ThemeProvider>
      </SafeAreaProvider>
    );
  }

  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={{ persister, maxAge: CACHE_AGE }}>
      <SafeAreaProvider>
        <ThemeProvider value={navigation}>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Protected guard={signedIn}>
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="capture" options={{ ...modal, title: "새 노트", ...(Platform.OS === "ios" ? { presentation: "formSheet", sheetGrabberVisible: true } : {}) }} />
              <Stack.Screen name="settings" options={{ ...modal, title: "설정" }} />
              <Stack.Screen name="move" options={{ ...modal, title: "이동할 곳" }} />
            </Stack.Protected>
            <Stack.Protected guard={!signedIn}>
              <Stack.Screen name="sign-in" />
            </Stack.Protected>
            {/* Signed out too: what waits here is on no server yet. */}
            <Stack.Screen name="waiting" options={{ ...modal, title: "보내기 대기" }} />
          </Stack>
          <Snackbar />
          <StatusBar style="auto" />
        </ThemeProvider>
      </SafeAreaProvider>
    </PersistQueryClientProvider>
  );
}
