import type { ExpoConfig } from "expo/config";

// The team id is personal and comes from the environment; nothing about the owner is committed.
const appleTeamId = process.env["APPLE_TEAM_ID"];

const ID = "dev.h82.secondbrain";
const INK = "#2b2824";

const config: ExpoConfig = {
  name: "Second Brain",
  slug: "second-brain",
  version: "1.0.0",
  scheme: ID,
  userInterfaceStyle: "automatic",
  // Never locked: iPhone Duo and large Android screens turn freely.
  orientation: "default",
  ios: {
    bundleIdentifier: ID,
    ...(appleTeamId ? { appleTeamId } : {}),
    icon: { light: "./assets/icon.png", dark: "./assets/icon-dark.png", tinted: "./assets/icon-tinted.png" },
    entitlements: { "com.apple.security.application-groups": [`group.${ID}`] },
  },
  android: {
    package: ID,
    adaptiveIcon: { foregroundImage: "./assets/adaptive-foreground.png", monochromeImage: "./assets/adaptive-monochrome.png", backgroundColor: INK },
    // Notes and the session stay out of device backups.
    allowBackup: false,
    predictiveBackGestureEnabled: true,
  },
  plugins: [
    "expo-router",
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-light.png",
        imageWidth: 160,
        backgroundColor: "#f7f6f9",
        dark: { image: "./assets/splash-dark.png", backgroundColor: "#121113" },
      },
    ],
    "expo-status-bar",
    "expo-web-browser",
    ["expo-secure-store", { faceIDPermission: false, configureAndroidBackup: false }],
    "expo-sqlite",
    "expo-background-task",
    "./plugins/with-share-extension",
    "./plugins/with-android-release",
  ],
  experiments: { typedRoutes: true, reactCompiler: true },
};

export default config;
