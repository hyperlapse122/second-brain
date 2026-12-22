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
    // What the system's sign-in prompt calls the app.
    infoPlist: { CFBundleName: "Second Brain" },
  },
  android: {
    package: ID,
    adaptiveIcon: { foregroundImage: "./assets/adaptive-foreground.png", monochromeImage: "./assets/adaptive-monochrome.png", backgroundColor: INK },
    // Notes and the session stay out of device backups.
    allowBackup: false,
    // The template asks to draw over other apps for its debug overlay. Nothing here needs that.
    blockedPermissions: ["android.permission.SYSTEM_ALERT_WINDOW"],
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
    "./plugins/with-android-dialog",
  ],
  experiments: { typedRoutes: true, reactCompiler: true },
};

export default config;
