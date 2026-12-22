import * as SecureStore from "expo-secure-store";
import { APP_GROUP } from "./config";

/** What the iOS share extension may know. The refresh token never goes here. `ShareStore.swift` reads it. */
export interface ShareConfig {
  origin: string;
  accessToken: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  workspace: string | null;
}

const KEY = "shareConfig";
const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: "share", accessGroup: APP_GROUP, keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function writeShareConfig(config: ShareConfig | null): Promise<void> {
  if (config) await SecureStore.setItemAsync(KEY, JSON.stringify(config), OPTIONS);
  else await SecureStore.deleteItemAsync(KEY, OPTIONS);
}
