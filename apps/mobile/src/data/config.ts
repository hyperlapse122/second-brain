/** Shared by the app and its iOS share extension, as both an App Group and a keychain access group. */
export const APP_GROUP = "group.dev.h82.secondbrain";

export const DEFAULT_ORIGIN = process.env.EXPO_PUBLIC_BRAIN_ORIGIN ?? "";

export const ALLOW_LOCAL_HTTP = __DEV__;
