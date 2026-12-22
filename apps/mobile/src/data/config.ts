import Constants from "expo-constants";

/** Shared by the app and its iOS share extension, as both an App Group and a keychain access group. From `app.config.ts`. */
export const APP_GROUP = Constants.expoConfig!.extra!["appGroup"] as string;

export const DEFAULT_ORIGIN = process.env.EXPO_PUBLIC_BRAIN_ORIGIN ?? "";

export const ALLOW_LOCAL_HTTP = __DEV__;
