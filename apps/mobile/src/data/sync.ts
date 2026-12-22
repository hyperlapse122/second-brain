import { drain } from "./outbox";
import { importShares } from "./shares";
import { showToast } from "./toast";

/** Takes in what was shared, then sends what is waiting. */
export async function sync(): Promise<void> {
  await importShares().catch(() => showToast("공유한 내용을 가져오지 못했어요. 앱을 다시 열면 또 시도해요."));
  await drain();
}
