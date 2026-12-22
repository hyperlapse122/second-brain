import { File, Paths } from "expo-file-system";
import type { ShareConfig } from "./share-config";

export type { ShareConfig };

/** The Android share screen only writes to the queue, so it needs no token. `ShareReceiverActivity.kt` reads this. */
export async function writeShareConfig(config: ShareConfig | null): Promise<void> {
  const file = new File(Paths.document, "share-config.json");
  if (!file.exists) file.create();
  file.write(JSON.stringify({ origin: config?.origin ?? null, workspace: config?.workspace ?? null }));
}
