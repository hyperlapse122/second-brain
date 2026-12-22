import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { DarkTheme, DefaultTheme, SplashScreen, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Platform, useColorScheme } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { startLifecycle } from "../data/lifecycle";
import { CACHE_AGE, persister, queryClient } from "../data/query";
import { sessionStore } from "../data/session";
import { useStore } from "../data/store";
import { Snackbar } from "../ui/snackbar";
import { useTheme } from "../ui/theme";

void SplashScreen.preventAutoHideAsync();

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
