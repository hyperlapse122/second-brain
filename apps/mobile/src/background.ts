import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { AppRegistry, Platform } from "react-native";
import { sessions } from "./data/session";
import { sync } from "./data/sync";

const TASK = "brain-sync";

// The iOS share extension sends with the access token but never renews it, so it is renewed well before it expires.
const RENEW_AHEAD = 12 * 3_600_000;

// Tasks must be defined when the bundle loads: the system can start the app without showing it.
TaskManager.defineTask(TASK, async () => {
  try {
    await sessions.fresh({ marginMs: RENEW_AHEAD }).catch(() => {});
    await sync();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * The system decides when it runs; the interval is only the shortest wait, in minutes. Where background tasks are not
 * available, as on every iOS simulator, registering would only log a warning over the app.
 */
export async function registerBackgroundSync(): Promise<void> {
  if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) return;
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 60 });
}

// Started by `ShareDrainService` after the Android share target saved an item.
if (Platform.OS === "android") AppRegistry.registerHeadlessTask("BrainShareDrain", () => () => sync().catch(() => {}));
